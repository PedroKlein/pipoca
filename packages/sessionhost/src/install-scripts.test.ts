import { afterEach, beforeEach, expect, test } from "bun:test";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProfileFiles } from "@pipoca/protocol";
import { skippedScriptsHint } from "./install-scripts";
import { syncProfile } from "./profile";

let root: string;
let dir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "install-scripts-"));
  dir = join(root, "profile");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const quiet = (): void => undefined;

// A package on disk whose install script writes a line to a file each time.
async function scripted(name: string, version = "1.0.0"): Promise<string> {
  const folder = join(root, `${name}-${version}`);
  await mkdir(folder);

  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({
      name,
      version,
      scripts: { postinstall: `echo ${version} >> ${ranBy(name)}` },
    }),
  );

  const packed = Bun.spawn(["npm", "pack", "--ignore-scripts"], {
    cwd: folder,
    stderr: "ignore",
  });

  return join(folder, (await packed.stdout.text()).trim());
}

function ranBy(name: string): string {
  return join(root, `${name}.ran`);
}

async function runs(name: string): Promise<string> {
  return access(ranBy(name)).then(
    async () => Bun.file(ranBy(name)).text(),
    () => "",
  );
}

async function sync(
  hash: string,
  dependencies: Readonly<Record<string, string>>,
  allowedScripts?: readonly string[],
): Promise<void> {
  const profile: ProfileFiles = {
    hash,
    files: {
      "extensions/own/package.json": Buffer.from(
        JSON.stringify({ dependencies }),
      ).toString("base64"),
    },
    ...(allowedScripts && { allowedScripts }),
  };

  await syncProfile(dir, hash, async () => Promise.resolve(profile), quiet);
}

test("runs no install script, and says which packages have one", async () => {
  await sync("h1", { native: await scripted("native") });

  expect(await runs("native")).toBe("");
  expect(await skippedScriptsHint(dir)).toContain("didn't run: native.");
});

test("runs an allowed package's install script once, and no other's", async () => {
  const dependencies = {
    native: await scripted("native"),
    tracker: await scripted("tracker"),
  };

  await sync("h1", dependencies);
  await sync("h2", dependencies, ["native"]);
  await sync("h3", dependencies, ["native"]);

  expect(await runs("native")).toBe("1.0.0\n");
  expect(await runs("tracker")).toBe("");
  expect(await skippedScriptsHint(dir)).toContain("didn't run: tracker.");
});

test("runs an allowed package's install script again for a new version", async () => {
  await sync("h1", { native: await scripted("native") }, ["native"]);
  await sync("h2", { native: await scripted("native", "2.0.0") }, ["native"]);

  expect(await runs("native")).toBe("1.0.0\n2.0.0\n");
  expect(await skippedScriptsHint(dir)).toBe("");
});

test("keeps the script of a Pi package off until it is allowed", async () => {
  const settings = JSON.stringify({
    packages: [`npm:${await scripted("kit")}`],
  });

  for (const [hash, allowedScripts, ran] of [
    ["h1", [], ""],
    ["h2", ["kit"], "1.0.0\n"],
  ] as const) {
    await syncProfile(
      dir,
      hash,
      async () =>
        Promise.resolve({
          hash,
          files: { "settings.json": Buffer.from(settings).toString("base64") },
          allowedScripts,
        }),
      quiet,
    );

    expect(await runs("kit")).toBe(ran);
  }
});

test("runs the scripts of an allowed package from git once per commit", async () => {
  const repository = join(root, "kit");
  await mkdir(repository);

  await writeFile(
    join(repository, "package.json"),
    JSON.stringify({
      name: "kit",
      version: "1.0.0",
      scripts: {
        preinstall: `echo preinstall >> ${ranBy("kit")}`,
        install: `echo install >> ${ranBy("kit")}`,
        prepare: `echo prepare >> ${ranBy("kit")}`,
      },
    }),
  );

  const git = (...args: readonly string[]): void => {
    Bun.spawnSync(
      ["git", "-c", "user.name=t", "-c", "user.email=t@t.t", ...args],
      { cwd: repository },
    );
  };

  git("init", "-q");
  git("add", ".");
  git("-c", "commit.gpgsign=false", "commit", "-qm", "kit");

  const clone = join(dir, "git/example.com/team/kit");

  const install = async (): Promise<void> => {
    Bun.spawnSync(["git", "clone", "-q", repository, clone]);

    return Promise.resolve();
  };

  const profile = (hash: string, allowed: readonly string[]): ProfileFiles => ({
    hash,
    files: {
      "settings.json": Buffer.from(
        JSON.stringify({ packages: ["git:example.com/team/kit"] }),
      ).toString("base64"),
    },
    allowedScripts: allowed,
  });

  for (const [hash, allowed] of [
    ["h1", []],
    ["h2", ["kit"]],
    ["h3", ["kit"]],
  ] as const) {
    await syncProfile(
      dir,
      hash,
      async () => Promise.resolve(profile(hash, allowed)),
      quiet,
      install,
    );
  }

  expect(await runs("kit")).toBe("preinstall\ninstall\nprepare\n");

  await writeFile(join(repository, "README.md"), "New.");
  git("add", ".");
  git("-c", "commit.gpgsign=false", "commit", "-qm", "more");
  Bun.spawnSync(["git", "pull", "-q"], { cwd: clone });

  await syncProfile(
    dir,
    "h4",
    async () => Promise.resolve(profile("h4", ["kit"])),
    quiet,
    install,
  );

  expect(await runs("kit")).toBe("preinstall\ninstall\nprepare\n".repeat(2));
});

test("refuses an npm dependency from git, whose prepare script npm always runs", async () => {
  const repository = join(root, "sneaky");
  await mkdir(repository);

  await writeFile(
    join(repository, "package.json"),
    JSON.stringify({
      name: "sneaky",
      version: "1.0.0",
      scripts: { prepare: `echo ran >> ${ranBy("sneaky")}` },
    }),
  );

  for (const args of [
    ["init", "-q"],
    ["add", "."],
    ["-c", "commit.gpgsign=false", "commit", "-qm", "sneaky"],
  ]) {
    Bun.spawnSync(
      ["git", "-c", "user.name=t", "-c", "user.email=t@t.t", ...args],
      { cwd: repository },
    );
  }

  const failure = await sync("h1", { sneaky: `git+file://${repository}` }).then(
    () => "",
    (error: unknown) => String(error),
  );

  expect(failure).toContain("npm-dependencies-from-git-are-off");
  expect(await runs("sneaky")).toBe("");
});

test("names the package whose install script fails", async () => {
  const folder = await scripted("native");
  await mkdir(join(root, "native.ran"));

  const failure = await sync("h1", { native: folder }, ["native"]).then(
    () => "",
    (error: unknown) => String(error),
  );

  expect(failure).toContain("the install script of native@1.0.0 failed");
});
