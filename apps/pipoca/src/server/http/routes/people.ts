import { existsSync } from "node:fs";
import { HttpError, NotFound } from "@pipoca/plugins";
import { folderFiles } from "@pipoca/profiles";
import type { Teammate } from "@pipoca/protocol";
import type { AccessToken } from "@pipoca/people";
import { gitInstalled } from "@pipoca/workspaces";
import type { ApiDeps, Group } from "../deps";
import type { Handlers } from "../router";

export function peopleRoutes({
  people,
  plugins,
  sessions,
  log,
  url,
}: ApiDeps): Handlers<Group<"people"> | Group<"invites">> {
  return {
    // Everyone names people in team work and sees who is here; admins also
    // see their roles and when they were last active.
    "people.list": ({ caller }) => {
      const here = people.here();
      const users = people.users();

      const teammates = new Map(
        users.map(
          ({
            id,
            name,
            username,
            displayName,
            accessOff,
          }): [string, Teammate] => [
            id,
            {
              id,
              name,
              ...(username !== undefined && { username }),
              ...(displayName !== undefined && { displayName }),
              here: here.has(id),
              ...(accessOff === true && { accessOff }),
            },
          ],
        ),
      );

      return caller.admin
        ? people
            .people()
            .map((person) => ({ ...person, ...teammates.get(person.id) }))
        : [...teammates.values()];
    },
    "people.update": ({ params: { id }, body: { admin, access }, caller }) => {
      if (access === false && id === caller.id) {
        throw new HttpError(
          409,
          "You can't turn off your own access. Ask another admin.",
          "own_access",
        );
      }

      if (admin !== undefined) {
        const changed = people.changeRole(id, admin);

        if (changed === "last_admin") {
          throw new HttpError(
            409,
            "The server needs an admin: make someone else an admin first.",
            "last_admin",
          );
        }

        if (changed !== "not_found") {
          log("role changed", { userId: id, admin });
        }
      }

      if (
        access !== undefined &&
        people.changeAccess(id, access) !== "not_found"
      ) {
        sessions.accessChanged(id);

        plugins.publish({
          type: "PersonAccessChanged",
          person: { id, name: people.userById(id)?.name ?? "" },
          access,
        });

        log("access changed", { userId: id, access });
      }

      const person = people.people().find((each) => each.id === id);

      if (person === undefined) {
        throw new NotFound("Not found.");
      }

      return person;
    },
    "invites.list": () => people.invites(),
    "invites.create": ({ request, body, caller }) => {
      const { emails = [], admin = false, days = 7 } = body;
      const made = people.invite(caller.id, emails, admin, days);
      const name = people.userById(caller.id)?.name ?? "An admin";

      for (const invite of made) {
        if (invite.email !== null) {
          plugins.publish({
            type: "PersonInvited",
            email: invite.email,
            link: `${url?.origin ?? originOf(request)}/#join/${invite.token}`,
            invitedBy: { id: caller.id, name },
            admin: invite.admin,
            expiresAt: invite.expiresAt,
          });
        }
      }

      log("people invited", {
        invites: made.length,
        link: made.some((invite) => invite.email === null),
        admin,
      });

      return made;
    },
    "invites.remove": ({ params: { id } }) => {
      if (!people.revokeInvite(id)) {
        throw new NotFound("Not found.");
      }

      return undefined;
    },
  };
}

export function meRoutes({
  people,
  signIn,
  environments,
  piFolder,
  log,
}: ApiDeps): Handlers<Exclude<Group<"me">, Group<"me.profileDefaults">>> {
  return {
    me: ({ caller }) => {
      const account = people.account(caller.id);

      if (account === undefined) {
        throw new HttpError(401, "Sign in again.", "signed_out");
      }

      return account;
    },
    "me.update": ({ body, caller }) => {
      const environment = body.defaultEnvironment;

      if (
        typeof environment === "string" &&
        !environments
          .list(caller.id)
          .some(
            ({ id, ownerId }) => id === environment && ownerId === caller.id,
          )
      ) {
        throw new HttpError(
          400,
          "Pick one of your own Environments.",
          "unknown_environment",
        );
      }

      const account = people.changeAccount(caller.id, body);

      if (account === undefined) {
        throw new HttpError(401, "Sign in again.", "signed_out");
      }

      return account;
    },
    "me.signIns.remove": ({ request, caller }) => {
      const cookie = signIn.endEverySession(caller.id, request);
      log("signed out everywhere", { userId: caller.id });

      return new Response(null, {
        status: 204,
        headers: { "set-cookie": cookie },
      });
    },
    "me.setup": ({ caller }) => people.setup(caller.id),
    "me.piSetup": () =>
      piFolder !== undefined && existsSync(piFolder)
        ? folderFiles(piFolder, "in your Pi agent folder", "/")
        : null,
    "me.machine": async () =>
      people.soloUser === undefined
        ? null
        : { git: await gitInstalled(), mac: process.platform === "darwin" },
    "me.setup.update": ({ body, caller }) => {
      if ("finished" in body) {
        people.finishSetup(caller.id);
      } else {
        people.dismissSetupStep(caller.id, body.dismiss);
      }

      return people.setup(caller.id);
    },
    "me.pinnedPages": ({ caller }) => ({
      pages: people.pinnedPages(caller.id),
    }),
    "me.pinnedPages.update": ({ body: { pages }, caller }) => {
      people.pinPages(caller.id, pages);

      return { pages: people.pinnedPages(caller.id) };
    },
    "me.modelChoices": ({ caller }) => people.modelChoices(caller.id),
    "me.modelChoices.update": ({ body, caller }) => {
      people.chooseModels(caller.id, body);

      return people.modelChoices(caller.id);
    },
    "me.accessTokens": ({ caller }) =>
      people.accessTokens(caller.id).map(tokenView),
    "me.accessTokens.create": ({ body: { name }, caller }) => {
      const { token, secret } = people.newAccessToken(caller.id, name);
      log("access token created", { tokenId: token.id });

      return { ...tokenView(token), secret };
    },
    "me.accessTokens.remove": ({ params: { id }, caller }) => {
      if (!people.revokeAccessToken(caller.id, id)) {
        throw new NotFound("Not found.");
      }

      log("access token revoked", { tokenId: id });

      return undefined;
    },
  };
}

function tokenView({
  id,
  name,
  createdAt,
}: AccessToken): Omit<AccessToken, "userId"> {
  return { id, name, createdAt };
}

// Without --url, the host the request came through. The Host header already
// passed the server's own site check, and HTTPS usually ends in a gateway in
// front of the server (ADR 0034).
function originOf(request: Request): string {
  const url = new URL(request.url);

  const secure =
    url.protocol === "https:" ||
    request.headers.get("x-forwarded-proto") === "https";

  return `${secure ? "https" : "http"}://${request.headers.get("host") ?? url.host}`;
}
