import { BadRequest, HttpError, NotFound } from "@pipoca/plugins";
import { VERSION as piVersion } from "@earendil-works/pi-coding-agent";
import { version as serverVersion } from "../../../../package.json";
import { mcpHandler } from "../../../mcp";
import type { ServerUpdate } from "@pipoca/protocol";
import { UpdateFailed } from "../../../updater";
import type { Releases } from "../../../releases";
import type { ApiDeps, Group } from "../deps";
import type { Handlers } from "../router";

// Tells one run of the server from the next, so a page waiting out a restart
// knows when the new one answers.
const started = new Date().toISOString();

export function serverRoutes({
  people,
  plugins,
  changes,
  checkStore,
  restart,
  releases,
  install,
  log,
  url,
}: ApiDeps): Handlers<"health" | "mcp" | "changes" | Group<"server">> {
  const mcp = mcpHandler(people, plugins, serverVersion, log, url);

  const update = (): ServerUpdate => ({
    ...known(releases).found(),
    installs: install !== undefined && restart !== undefined,
    running: restart?.busy() ?? 0,
  });

  let installing = false;

  return {
    health: () => {
      try {
        checkStore();
      } catch (error) {
        log("database unavailable", { error: String(error) });

        return Response.json({ status: "unavailable" }, { status: 503 });
      }

      return { status: "ok", version: serverVersion, pi: piVersion, started };
    },
    mcp: async ({ request }) => mcp(request),
    changes: ({ caller }) =>
      changes.stream((end) => people.connected(caller.id, end)),
    "server.update": update,
    "server.update.check": async () => {
      await known(releases).check();

      return update();
    },
    "server.update.install": async ({ body: { version, stepsDone } }) => {
      if (install === undefined || restart === undefined) {
        throw new BadRequest(
          "this server can't update itself, so update it where it was installed",
        );
      }

      const { newer, needsSteps } = update();

      if (newer[0]?.version !== version) {
        throw new HttpError(
          409,
          "Another release is the newest now. Look at it first.",
          "release_changed",
        );
      }

      if (needsSteps && stepsDone !== true) {
        throw new BadRequest(
          "the release notes can ask for more than an update, so confirm that you did it",
        );
      }

      if (installing) {
        throw new HttpError(409, "The server is already updating.", "updating");
      }

      installing = true;

      try {
        await install(version);
      } catch (error) {
        installing = false;

        throw error instanceof UpdateFailed
          ? new HttpError(
              502,
              `${error.message} The server still runs ${serverVersion}.`,
              "update_failed",
            )
          : error;
      }

      log("server restarting", { interrupted: restart.busy(), version });

      // After the answer is on its way.
      setTimeout(restart.now, 100);

      return undefined;
    },
    "server.restart": ({ body: { force } }) => {
      if (restart === undefined) {
        throw new BadRequest(
          "nothing starts this server again when it stops, so restart it yourself",
        );
      }

      const busy = restart.busy();

      // Sessions on the server's own runner stop with it mid-turn
      // (ADR 0022), so the user decides.
      if (busy > 0 && force !== true) {
        throw new HttpError(
          409,
          "Sessions are mid-turn on the server's own runner.",
          "busy",
          { sessions: busy },
        );
      }

      log("server restarting", { interrupted: busy });

      // After the answer is on its way.
      setTimeout(restart.now, 100);

      return undefined;
    },
  };
}

function known(releases: Releases | undefined): Releases {
  if (releases === undefined) {
    throw new NotFound("This server doesn't look for new releases.");
  }

  return releases;
}
