import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";

const installTimeoutMs = 5 * 60_000;

// Runs a program that installs something. Its own words end the error, since
// an exit code alone says little.
export async function runInstall(
  [executable = "", ...args]: readonly string[],
  options: { readonly cwd?: string; readonly env: NodeJS.ProcessEnv },
  timeoutMs = installTimeoutMs,
): Promise<void> {
  const child = spawn(executable, args, {
    ...options,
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
