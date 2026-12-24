import { existsSync } from "node:fs";
import type { RunsAs } from "@pipoca/protocol";
import { realPath } from "./real-path";
import { serviceRunning } from "./service";

// How this server was put here, which says who may replace its binary
// (ADR 0092). The desktop app updates the pipoca inside it.
export async function runsAs(
  env: Readonly<Record<string, string | undefined>>,
): Promise<RunsAs> {
  if (env["PIPOCA_DESKTOP"] !== undefined) {
    return "app";
  }

  if (
    env["KUBERNETES_SERVICE_HOST"] !== undefined ||
    existsSync("/.dockerenv") ||
    existsSync("/run/.containerenv")
  ) {
    return "container";
  }

  if (realPath(process.execPath).includes("/Cellar/")) {
    return "homebrew";
  }

  return (await serviceRunning(process.execPath)) ? "service" : "command";
}
