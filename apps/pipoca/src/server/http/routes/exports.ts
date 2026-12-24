import { BadRequest, Forbidden, HttpError } from "@pipoca/plugins";
import {
  anyoneCanRead,
  type CloneOptions,
  withTarget,
} from "@pipoca/repositories";
import { type Exported, setupExports } from "../../../exports";
import type { ApiDeps, Group } from "../deps";
import { credentialsFor } from "../private-address";
import type { Handlers, PersonCaller } from "../router";

// Exports of what people made, to a repository or a file (ADR 0091).
export function exportRoutes(deps: ApiDeps): Handlers<Group<"setups.exports">> {
  const { plugins, log } = deps;
  const { list, of } = setupExports(deps);

  const whoFor = (caller: PersonCaller, team = false) => {
    if (caller.team || (team && !caller.admin)) {
      throw new Forbidden("Only an admin exports what is the team's.");
    }

    return { id: caller.id, admin: caller.admin, team };
  };

  // The server writes only where the person has a git login, with that login.
  const loginFor = (url: string, caller: PersonCaller): CloneOptions => {
    const credentials = credentialsFor(url, `person:${caller.id}`, plugins);

    if (credentials === undefined) {
      throw new BadRequest(
        "Pipoca exports to an https:// repository on a git host you connected in Accounts.",
      );
    }

    return { anonymous: true, credentials };
  };

  return {
    "setups.exports": async ({ query: { team }, caller }) =>
      list(whoFor(caller, team)),
    "setups.exports.review": async ({ body: { picks, team, url }, caller }) => {
      const who = whoFor(caller, team);

      if (url === undefined) {
        return { ...(await of(who, picks)).review, repository: null };
      }

      return withTarget(url, loginFor(url, caller), async (target) => {
        const { review, changes } = await of(who, picks, target);

        return {
          ...review,
          repository: {
            commit: target.commit,
            anyoneCanRead: await anyoneCanRead(url),
            changes,
          },
        };
      });
    },
    "setups.exports.readers": async ({ query: { url }, caller }) => {
      loginFor(url, caller);

      return { anyoneCanRead: await anyoneCanRead(url) };
    },
    "setups.exports.download": async ({ body, caller }) => {
      const exported = await of(whoFor(caller, body.team), body.picks);

      refuseUnseen(exported, body);

      return new Response(
        await new Bun.Archive(Object.fromEntries(exported.files), {
          compress: "gzip",
        }).bytes(),
        {
          headers: {
            "content-type": "application/gzip",
            "content-disposition": 'attachment; filename="pipoca-setup.tar.gz"',
          },
        },
      );
    },
    "setups.exports.send": async ({ body, caller }) => {
      const { picks, team, url } = body;
      const who = whoFor(caller, team);

      return withTarget(url, loginFor(url, caller), async (target) => {
        if (target.commit !== body.commit) {
          throw changedMeanwhile("The repository");
        }

        const exported = await of(who, picks, target);

        refuseUnseen(exported, body);

        if (exported.changes.length === 0) {
          throw new BadRequest("The repository already holds all of this.");
        }

        const commit = await target.send(
          exported.folders,
          exported.files,
          `Export from Pipoca\n\n${exported.names.map((name) => `- ${name}`).join("\n")}\n`,
        );

        log("setup exported", { commit, team: who.team, picks: picks.length });

        return { commit };
      });
    },
  };
}

// Only what the person looked at goes out, and nothing that may be a key.
function refuseUnseen(
  { review }: Exported,
  {
    digest,
    notKeys,
  }: { readonly digest: string; readonly notKeys: readonly string[] },
): void {
  if (review.digest !== digest) {
    throw changedMeanwhile("What you picked");
  }

  if (review.suspects.some(({ hash }) => !notKeys.includes(hash))) {
    throw new BadRequest(
      "Something in it looks like a key. Remove it, or say it isn't one.",
    );
  }
}

function changedMeanwhile(what: string): HttpError {
  return new HttpError(
    409,
    `${what} changed since you looked. Look at it again.`,
    "repository_changed",
  );
}
