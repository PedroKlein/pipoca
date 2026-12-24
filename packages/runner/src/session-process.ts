import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import type { SessionPart } from "@pipoca/plugins/host";
import type { Log, SessionStart } from "@pipoca/protocol";
import {
  type HostedSession,
  hostSession,
  type SessionOptions,
  type TerminalCommand,
} from "@pipoca/sessionhost";
import { httpSessionStream } from "./client";
import { type ContainerSession, serverInContainer } from "./container";
import { installedParts } from "./parts";

interface SessionParts {
  readonly parts: readonly SessionPart[];
  readonly pluginConfig: Readonly<Record<string, unknown>>;
}

// The binary the runner is part of, which it starts again for each Session
// and each Profile package install.
export interface Binary {
  readonly command: readonly string[];
  readonly version: string;
  // The Session parts an assignment names, an installed plugin's loaded from
  // the file the runner fetched it into.
  readonly parts: (
    assignment: SessionStart,
    installed: (name: string, hash: string) => Promise<string>,
  ) => Promise<SessionParts>;
}

export async function sessionParts(
  binary: Binary,
  server: string,
  assignment: SessionStart,
  sessionDir: string,
): Promise<SessionParts> {
  return binary.parts(
    assignment,
    installedParts(server, assignment, sessionDir),
  );
}

interface SessionSpec {
  readonly server: string;
  readonly assignment: SessionStart;
  readonly options: Omit<SessionOptions, "models">;
}

type ChildMessage =
  | { readonly type: "ready" }
  | { readonly type: "failed"; readonly error: string }
  | { readonly type: "terminal"; readonly command: TerminalCommand };

const stopTimeoutMs = 10_000;
const installTimeoutMs = 5 * 60_000;

// What the Session's BROWSER runs, from inside its container too.
export function pageOpener(binary: Binary): readonly string[] {
  return [...binary.command, "open"];
}

// Runs one Session in a child process (ADR 0017). The child asks the agent to
// open its terminals, since the agent keeps them.
export async function spawnSession(
  binary: Binary,
  spec: SessionSpec,
  log: Log,
  openTerminal: (command: TerminalCommand) => void,
  // Ends a Session that is still starting, such as one that waits for an
  // answer nobody gives.
  signal: AbortSignal,
  container?: ContainerSession,
): Promise<
  HostedSession & {
    // Stops the Session at once, leaving its running tools unanswered.
    readonly halt: () => Promise<void>;
    readonly exited: Promise<number | null>;
  }
> {
  const [executable = process.execPath, ...args] = container?.run ?? [
    ...binary.command,
    "session",
  ];

  // Pi's tools inherit the Environment's variables from the process, and a
  // container gets them from the docker client's.
  const child = spawn(executable, args, {
    env: { ...process.env, ...spec.assignment.environment.variables },
    stdio: ["pipe", "pipe", "inherit"],
  });

  const exited = new Promise<number | null>((resolve) => {
    child.once("exit", resolve);
  });

  await once(child, "spawn");

  const sent = container
    ? { ...spec, server: serverInContainer(spec.server) }
    : spec;

  child.stdin.write(`${JSON.stringify(sent)}\n`);

  log("session process started", {
    pid: child.pid,
    ...(container && { container: container.name }),
  });

  const kill = (): void => {
    child.kill("SIGKILL");
    if (container) {
      const [docker = "docker", ...killArgs] = container.kill;
      spawn(docker, killArgs, { stdio: "ignore" }).on("error", () => undefined);
    }
  };

  const ended = async (ask: () => void): Promise<void> => {
    ask();
    const timer = setTimeout(kill, stopTimeoutMs);
    await exited;
    clearTimeout(timer);
  };

  const stop = async (): Promise<void> => {
    await ended(() => child.stdin.end());
  };

  const halt = async (): Promise<void> => {
    await ended(() => child.kill("SIGTERM"));
  };

  const abandon = (): void => {
    void halt();
  };

  signal.addEventListener("abort", abandon);

  if (signal.aborted) {
    abandon();
  }

  return new Promise((resolve, reject) => {
    createInterface({ input: child.stdout }).on("line", (line) => {
      const message = childMessage(line);
      if (line === "") {
        return;
      }

      if (message === undefined) {
        log("session process output", { line });
      } else if (message.type === "ready") {
        signal.removeEventListener("abort", abandon);
        resolve({ stop, halt, exited });
      } else if (message.type === "failed") {
        reject(new Error(message.error));
      } else {
        openTerminal(message.command);
      }
    });

    void exited.then((code) => {
      reject(new Error(`session process exited with code ${String(code)}`));
    });
  });
}

// Installs a Profile's package in a child process, so git signs in with the
// Session owner's logins without them reaching this process's environment.
// git's own words end the error, since its exit code alone says little.
export async function installPackageApart(
  binary: Pick<Binary, "command">,
  dir: string,
  source: string,
  env: Readonly<Record<string, string | undefined>>,
  timeoutMs = installTimeoutMs,
): Promise<void> {
  const [executable = process.execPath, ...args] = binary.command;

  const child = spawn(executable, [...args, "install-package", dir, source], {
    env: { ...env, GIT_TERMINAL_PROMPT: "0" },
    stdio: ["ignore", process.stderr, "pipe"],
  });

  let errors = "";

  child.stderr.on("data", (chunk: Buffer) => {
    process.stderr.write(chunk);
    errors = (errors + chunk.toString()).slice(-2000);
  });

  // A program it started, such as a git that waits on a host that never
  // answers, keeps its output open, so this doesn't wait for that to close.
  const [code] = (await Promise.race([
    once(child, "close"),
    sleep(timeoutMs, undefined, { ref: false }).then(() => {
      child.kill("SIGKILL");
      child.stderr.destroy();

      throw new Error(
        `it took longer than ${String(timeoutMs / 60_000)} minutes`,
      );
    }),
  ])) as [number | null];

  if (code !== 0) {
    throw new Error(errors.trim() || `exited with code ${String(code)}`);
  }
}

export async function runSessionProcess(
  binary: Binary,
  base: Log,
): Promise<void> {
  // The agent sends SIGTERM when it is going down itself. Killing the tools
  // and exiting in one step leaves no turn of the event loop to save a killed
  // tool's result, so the reload records the call as interrupted rather than
  // as a failed command.
  process.once("SIGTERM", () => {
    try {
      killChildren();
    } finally {
      process.exit(143);
    }
  });

  const input = createInterface({ input: process.stdin });
  const lines = input[Symbol.asyncIterator]();
  const first = await lines.next();
  if (first.done === true) {
    return;
  }

  const spec = JSON.parse(first.value) as SessionSpec;
  const { sessionId } = spec.assignment;

  // Parts of Pi, such as its MCP extension, find the agent folder only here.
  process.env["PI_CODING_AGENT_DIR"] = spec.options.agentDir;

  const log: Log = (message, fields) => {
    base(message, { sessionId, ...fields });
  };

  const send = (message: ChildMessage): void => {
    // An extension may have left a line of its own open.
    process.stdout.write(`\n${JSON.stringify(message)}\n`);
  };

  let hosted: HostedSession | undefined;
  let stopping: Promise<never> | undefined;

  const stop = async (): Promise<never> => {
    stopping ??= (async () => {
      await hosted?.stop();
      log("session process stopped");
      process.exit(0);
    })();

    return stopping;
  };

  try {
    hosted = await hostSession(
      {
        ...spec.options,
        firstMessage: spec.assignment.firstMessage,
        ...(await sessionParts(
          binary,
          spec.server,
          spec.assignment,
          spec.options.sessionDir,
        )),
        opener: pageOpener(binary),
      },
      httpSessionStream(spec.server, spec.assignment, log, () => {
        void stop();
      }),
      log,
      (command) => {
        send({ type: "terminal", command });
      },
    );
  } catch (error) {
    send({
      type: "failed",
      error: error instanceof Error ? error.message : String(error),
    });

    process.exit(1);
  }

  send({ type: "ready" });

  // The agent closes stdin to stop the Session, or by exiting.
  while ((await lines.next()).done !== true) {
    // nothing else arrives on stdin
  }

  await stop();
}

// Pi starts each command in its own process group, which a group kill ends
// along with whatever the command started.
function killChildren(): void {
  const found = spawnSync("pgrep", ["-P", String(process.pid)], {
    encoding: "utf8",
  });

  for (const pid of found.stdout.split("\n").filter(Boolean).map(Number)) {
    if (!killed(-pid)) {
      killed(pid);
    }
  }
}

function killed(target: number): boolean {
  try {
    process.kill(target, "SIGKILL");

    return true;
  } catch {
    return false;
  }
}

function childMessage(line: string): ChildMessage | undefined {
  try {
    const message: unknown = JSON.parse(line);

    return isChildMessage(message) ? message : undefined;
  } catch {
    return undefined;
  }
}

function isChildMessage(value: unknown): value is ChildMessage {
  if (typeof value !== "object" || value === null || !("type" in value)) {
    return false;
  }

  switch (value.type) {
    case "ready":
      return true;
    case "failed":
      return "error" in value && typeof value.error === "string";
    case "terminal":
      return "command" in value && isTerminalCommand(value.command);
    default:
      return false;
  }
}

function isTerminalCommand(value: unknown): value is TerminalCommand {
  return (
    typeof value === "object" &&
    value !== null &&
    "actor" in value &&
    typeof value.actor === "string" &&
    "type" in value &&
    value.type === "terminal" &&
    "terminalId" in value &&
    typeof value.terminalId === "string" &&
    "cols" in value &&
    typeof value.cols === "number" &&
    "rows" in value &&
    typeof value.rows === "number"
  );
}
