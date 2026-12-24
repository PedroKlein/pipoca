import { Forbidden } from "@pipoca/plugins";
import type { ImportSetup, Owner, SetupPlugin } from "@pipoca/protocol";
import {
  type Clone,
  InvalidRepository,
  type ListedPlugin,
  manifestFound,
  pluginsIn,
  repositoryFile,
  repositoryFolder,
} from "@pipoca/repositories";
import { pluginIn, pluginTexts } from "../../../installed";
import { isUpload } from "../../../setups";
import type { ApiDeps, Group } from "../deps";
import { packageVersions } from "../package-versions";
import { changedSince, checkFetchable } from "../private-address";
import { changed } from "./plugins";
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

  const versions = packageVersions(plugins, log);

  // The versions the person set, and the ones packages without one install
  // now, as when a Profile is saved.
  const allVersions = async (
    { dir }: Clone,
    { profiles: paths, versions: set = {}, team }: ImportSetup,
    caller: PersonCaller,
  ): Promise<Readonly<Record<string, string>>> => {
    const owner: Owner = team === true ? "team" : `person:${caller.id}`;

    const loose = profiles
      .loosePackages(dir, paths)
      .filter((source) => !Object.hasOwn(set, source));

    const found = await Promise.all(
      loose.map(async (source) => {
        const { exact } = await versions.find(source, owner);

        return exact === null ? [] : [[source, exact] as const];
      }),
    );

    return { ...Object.fromEntries(found.flat()), ...set };
  };

  return {
    "setups.read": async ({ query: { url }, caller }) =>
      open({ url }, caller, async ({ dir, commit }) => ({
        commit,
        found: manifestFound(dir),
        readme: readmeIn(dir),
        profiles: [...profiles.reviewed(dir)],
        plugins: await Promise.all(
          pluginsIn(dir).map(async (each) => pluginListed(dir, each)),
        ),
      })),
    "setups.plugin": async ({ query: { url, path, commit }, caller }) =>
      open(
        { url, ...(commit !== undefined && { commit }) },
        caller,
        async (clone) => {
          const folder = repositoryFolder(clone.dir, path ?? ".");
          const { id, description, parts = [] } = await pluginIn(folder);

          return {
            id,
            description,
            parts,
            files: await pluginTexts(folder),
            commit: clone.commit,
          };
        },
      ).catch(changedSince),
    "setups.plugin.install": async ({ body, caller }) => {
      const { url, path, commit } = body;

      return open({ url, commit }, caller, async ({ dir }) =>
        changed(
          await plugins.install({
            folder: repositoryFolder(dir, path ?? "."),
            ...(!isUpload(url) && {
              source: {
                url,
                ...(path !== undefined && { path }),
                pinned: commit,
              },
            }),
          }),
        ),
      ).catch(changedSince);
    },
    "setups.import": async ({ body, caller }) => {
      const { url, commit, team = false } = body;

      if (caller.team || (team && !caller.admin)) {
        throw new Forbidden("Only an admin imports for the team.");
      }

      const made = await open({ url, commit }, caller, async (clone) =>
        profiles.importFrom(caller.id, clone, body.profiles, {
          url: isUpload(url) ? undefined : url,
          team,
          versions: await allVersions(clone, body, caller),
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

async function pluginListed(
  dir: string,
  listed: ListedPlugin,
): Promise<SetupPlugin> {
  const unread = {
    ...listed,
    id: null,
    description: "",
    parts: [],
    problem: null,
  };

  if (listed.path === null) {
    return unread;
  }

  try {
    const {
      id,
      description,
      parts = [],
    } = await pluginIn(repositoryFolder(dir, listed.path));

    return { ...unread, id, description, parts };
  } catch (error) {
    if (error instanceof InvalidRepository) {
      return { ...unread, problem: error.message };
    }

    throw error;
  }
}

function readmeIn(dir: string): string | null {
  try {
    return repositoryFile(dir, "README.md");
  } catch {
    return null;
  }
}
