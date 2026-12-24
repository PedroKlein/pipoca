import { existsSync } from "node:fs";
import type { RunsAs } from "@pipoca/protocol";
import { realPath } from "./real-path";

// How this server was put here, which says who may replace its binary
// (ADR 0092). The desktop app updates the pipoca inside it.
export function runsAs(
  env: Readonly<Record<string, string | undefined>>,
  isService: boolean,
): RunsAs {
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

  return isService ? "service" : "command";
}
