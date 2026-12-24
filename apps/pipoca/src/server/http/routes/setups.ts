import { Forbidden } from "@pipoca/plugins";
import type { Owner } from "@pipoca/protocol";
import {
  type Clone,
  manifestFound,
  repositoryFile,
} from "@pipoca/repositories";
import { isUpload } from "../../../setups";
import type { ApiDeps, Group } from "../deps";
import { changedSince, checkFetchable } from "../private-address";
import type { Handlers, PersonCaller } from "../router";

// Setups shared as git repositories or files (ADR 0091).
export function setupRoutes({
  profiles,
  plugins,
  setups,
  log,
}: ApiDeps): Handlers<Group<"setups">> {
  const open = async <T>(
    source: { readonly url: string; readonly commit?: string },
    caller: PersonCaller,
    work: (clone: Clone) => Promise<T> | T,
  ): Promise<T> => {
    const owner: Owner = `person:${caller.id}`;

    return setups.open(
      { ...source, person: caller.id },
      async () => checkFetchable(source.url, owner, plugins),
      work,
    );
  };

  return {
    "setups.read": async ({ query: { url }, caller }) =>
      open({ url }, caller, ({ dir, commit }) => ({
        commit,
        found: manifestFound(dir),
        readme: readmeIn(dir),
        profiles: [...profiles.reviewed(dir)],
      })),
    "setups.import": async ({ body, caller }) => {
      const { url, commit, team = false, versions } = body;

      if (caller.team || (team && !caller.admin)) {
        throw new Forbidden("Only an admin imports for the team.");
      }

      const made = await open({ url, commit }, caller, (clone) =>
        profiles.importFrom(caller.id, clone, body.profiles, {
          url: isUpload(url) ? undefined : url,
          team,
          versions,
        }),
      ).catch(changedSince);

      log("setup imported", {
        commit,
        team,
        profiles: made.map(({ id }) => id),
      });

      return [...made];
    },
    "setups.uploads.create": async ({ request, caller }) => ({
      url: await setups.keep(caller.id, await request.bytes()),
    }),
  };
}

function readmeIn(dir: string): string | null {
  try {
    return repositoryFile(dir, "README.md");
  } catch {
    return null;
  }
}
