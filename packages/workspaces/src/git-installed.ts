import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

// Whether git runs here. A Mac without the developer tools has a git that
// only opens a prompt to install them, so that one isn't run to find out.
export async function gitInstalled(): Promise<boolean> {
  if (
    process.platform === "darwin" &&
    (await output("which", "git")) === "/usr/bin/git"
  ) {
    return (await output("xcode-select", "-p")) !== undefined;
  }

  return (await output("git", "--version")) !== undefined;
}

async function output(
  program: string,
  arg: string,
): Promise<string | undefined> {
  return run(program, [arg]).then(
    ({ stdout }) => stdout.trim(),
    () => undefined,
  );
}
