import { execFile } from "node:child_process";
import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import type { Log } from "@pipoca/protocol";
import { runInstall } from "./install";

// Named for the error npm gives when a package depends on one from git.
const noGit = "npm-dependencies-from-git-are-off";

// An environment for npm installs, since a package or one of its dependencies
// can bring a script that runs any code. Those a Profile allows run after it
// (ADR 0091). npm runs the prepare script of a dependency from git even with
// scripts off, so it gets no git. Pi clones its own packages without npm.
export function withoutScripts(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const others = Object.entries(env).filter(
    ([name]) =>
      !["npm_config_ignore_scripts", "npm_config_git"].includes(
        name.toLowerCase(),
      ),
  );

  return {
    ...Object.fromEntries(others),
    npm_config_ignore_scripts: "true",
    npm_config_git: noGit,
  };
}

// The packages whose install scripts didn't run, in a Profile's folder.
const skippedFile = ".pipoca-skipped-scripts.json";

// The packages of one node_modules whose scripts ran, by name@version. It
// goes when node_modules does.
const ranFile = ".pipoca-scripts.json";

// The scripts npm runs when it installs a package from git.
const ownScripts = ["preinstall", "install", "postinstall", "prepare"] as const;

interface Installed {
  readonly name: string;
  readonly version: string;
}

// Runs the install scripts of the allowed packages under a Profile's folder
// that haven't run yet, and remembers which others have one.
export async function runAllowedScripts(
  dir: string,
  allowed: readonly string[],
  log: Log,
): Promise<void> {
  const { trees, clones } = await installsIn(dir);
  const skipped = new Set<string>();

  const run = async (
    names: readonly string[],
    folder: string,
    commands: readonly (readonly string[])[],
  ): Promise<void> => {
    log("running install scripts", {
      packages: names,
      folder: relative(dir, folder),
    });

    for (const command of commands) {
      await runInstall(command, {
        cwd: folder,
        env: process.env,
      }).catch((error: unknown) => {
        throw new Error(
          `the install script of ${names.join(", ")} failed: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      });
    }
  };

  for (const tree of trees) {
    const scripted = await withScripts(tree);
    const marker = join(tree, "node_modules", ranFile);
    const ran = await listIn(marker);

    const [wanted, others] = split(scripted, ({ name }) =>
      allowed.includes(name),
    );

    const waiting = wanted.map(specOf).filter((spec) => !ran.includes(spec));

    for (const { name } of others) {
      skipped.add(name);
    }

    if (waiting.length > 0) {
      await run(waiting, tree, [
        ["npm", "rebuild", ...waiting, "--ignore-scripts=false"],
      ]);

      // One that was updated runs again if its old version comes back.
      const present = scripted.map(specOf);

      await write(marker, [
        ...ran.filter((spec) => present.includes(spec)),
        ...waiting,
      ]);
    }
  }

  for (const clone of clones) {
    const { name, scripts } = await manifestOf(clone);
    const own = ownScripts.filter((script) => script in scripts);

    if (name === undefined || own.length === 0) {
      continue;
    }

    if (!allowed.includes(name)) {
      skipped.add(name);
      continue;
    }

    const marker = join(clone, ".git", ranFile);
    const commit = await headOf(clone);

    if (!(await listIn(marker)).includes(commit)) {
      await run(
        [name],
        clone,
        // Without its hooks, since npm would run preinstall with install.
        own.map((script) => ["npm", "run", script, "--ignore-scripts"]),
      );

      await write(marker, [commit]);
    }
  }

  await write(join(dir, skippedFile), [...skipped].sort());

  if (skipped.size > 0) {
    log("install scripts left out", { packages: [...skipped].sort() });
  }
}

// What to add to an error when extensions don't load, since a package that
// needed its install script often fails that way.
export async function skippedScriptsHint(dir: string): Promise<string> {
  const skipped = await listIn(join(dir, skippedFile));

  return skipped.length === 0
    ? ""
    : ` These packages have an install script that didn't run: ${skipped.join(", ")}. If the extension needs one, allow it by name under Packages in the Profile.`;
}

// The folders with a node_modules that npm filled, and the packages Pi
// cloned with git.
async function installsIn(
  dir: string,
): Promise<{ readonly trees: string[]; readonly clones: string[] }> {
  const trees: string[] = [];
  const clones: string[] = [];

  const look = async (folder: string): Promise<void> => {
    const entries = await readdir(folder, { withFileTypes: true }).catch(
      () => [],
    );

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }

      if (entry.name === "node_modules") {
        trees.push(folder);
      } else if (entry.name === ".git") {
        clones.push(folder);
      } else {
        await look(join(folder, entry.name));
      }
    }
  };

  for (const top of ["npm", "git", "extensions", "skills"]) {
    await look(join(dir, top));
  }

  return { trees, clones };
}

async function headOf(clone: string): Promise<string> {
  const { stdout } = await promisify(execFile)("git", ["rev-parse", "HEAD"], {
    cwd: clone,
  });

  return stdout.trim();
}

async function withScripts(tree: string): Promise<readonly Installed[]> {
  const { packages } = await objectIn(
    join(tree, "node_modules", ".package-lock.json"),
  );

  if (!isRecord(packages)) {
    return [];
  }

  const found = Object.entries(packages).flatMap(([path, entry]) => {
    if (
      !isRecord(entry) ||
      entry["hasInstallScript"] !== true ||
      typeof entry["version"] !== "string"
    ) {
      return [];
    }

    const { name = path.split("node_modules/").at(-1), version } = entry;

    return typeof name === "string" ? [{ name, version }] : [];
  });

  return [...new Map(found.map((each) => [specOf(each), each])).values()];
}

async function manifestOf(folder: string): Promise<{
  readonly name: string | undefined;
  readonly scripts: Readonly<Record<string, unknown>>;
}> {
  const { name, scripts } = await objectIn(join(folder, "package.json"));

  return {
    name: typeof name === "string" ? name : undefined,
    scripts: isRecord(scripts) ? scripts : {},
  };
}

function specOf({ name, version }: Installed): string {
  return `${name}@${version}`;
}

function split<T>(
  items: readonly T[],
  into: (item: T) => boolean,
): readonly [readonly T[], readonly T[]] {
  return [items.filter(into), items.filter((item) => !into(item))];
}

async function write(file: string, list: readonly string[]): Promise<void> {
  await writeFile(`${file}.tmp`, JSON.stringify(list));
  await rename(`${file}.tmp`, file);
}

async function listIn(file: string): Promise<readonly string[]> {
  const value = await jsonIn(file);

  return Array.isArray(value)
    ? value.filter((each): each is string => typeof each === "string")
    : [];
}

async function objectIn(
  file: string,
): Promise<Readonly<Record<string, unknown>>> {
  const value = await jsonIn(file);

  return isRecord(value) ? value : {};
}

async function jsonIn(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
