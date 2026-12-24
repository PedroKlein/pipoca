import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProfileFiles } from "@pipoca/protocol";
import { installDependencies, syncProfile } from "./profile";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "profile-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function profileOf(
  hash: string,
  files: Record<string, string>,
): () => Promise<ProfileFiles> {
  return async () =>
    Promise.resolve({
      hash,
      files: Object.fromEntries(
        Object.entries(files).map(([path, text]) => [
          path,
          Buffer.from(text).toString("base64"),
        ]),
      ),
    });
}

const quiet = (): void => undefined;

async function failure(sync: Promise<void>): Promise<string> {
  return sync.then(
    () => "",
    (error: unknown) => String(error),
  );
}

test("writes a Profile's files and removes what it dropped", async () => {
  const dir = join(root, "profile");

  await syncProfile(
    dir,
    "h1",
    profileOf("h1", {
      "AGENTS.md": "Be brief.",
      "SYSTEM.md": "You are a reviewer.",
      "skills/review/SKILL.md": "# Review",
    }),
    quiet,
  );

  expect(await readFile(join(dir, "AGENTS.md"), "utf8")).toBe("Be brief.");

  expect(await readFile(join(dir, "skills/review/SKILL.md"), "utf8")).toBe(
    "# Review",
  );

  await syncProfile(
    dir,
    "h2",
    profileOf("h2", { "AGENTS.md": "Be thorough." }),
    quiet,
  );

  expect(await readdir(dir)).not.toContain("SYSTEM.md");
  expect(await readdir(dir)).not.toContain("skills");
  expect(await readFile(join(dir, "AGENTS.md"), "utf8")).toBe("Be thorough.");
});

test("takes a file that became a folder and a folder that became a file", async () => {
  const dir = join(root, "profile");

  await syncProfile(
    dir,
    "h1",
    profileOf("h1", { "prompts/fix": "Fix it.", "skills/a/SKILL.md": "# A" }),
    quiet,
  );

  await syncProfile(
    dir,
    "h2",
    profileOf("h2", { "prompts/fix/bug.md": "Fix the bug.", skills: "none" }),
    quiet,
  );

  expect(await readFile(join(dir, "prompts/fix/bug.md"), "utf8")).toBe(
    "Fix the bug.",
  );

  expect(await readFile(join(dir, "skills"), "utf8")).toBe("none");
});

test("makes a skill's script runnable", async () => {
  const dir = join(root, "profile");

  await syncProfile(
    dir,
    "h1",
    profileOf("h1", {
      "skills/review/check": "#!/bin/sh\necho checked",
      "skills/review/SKILL.md": "# Review",
    }),
    quiet,
  );

  const checked = Bun.spawnSync([join(dir, "skills/review/check")]);
  const skill = await stat(join(dir, "skills/review/SKILL.md"));

  expect(checked.stdout.toString()).toBe("checked\n");
  expect(skill.mode & 0o111).toBe(0);
});

test("installs the npm packages an extension needs, which a Profile leaves out", async () => {
  const dir = join(root, "profile");
  const greeting = join(root, "greeting");
  await mkdir(greeting);

  await writeFile(
    join(greeting, "package.json"),
    JSON.stringify({ name: "greeting", version: "1.0.0", main: "index.js" }),
  );

  await writeFile(join(greeting, "index.js"), 'module.exports = "hello";');

  await syncProfile(
    dir,
    "h1",
    profileOf("h1", {
      "extensions/greet/index.ts":
        'import greeting from "greeting"; console.log(greeting);',
      "extensions/greet/package.json": JSON.stringify({
        dependencies: { greeting: `file:${greeting}` },
        peerDependencies: { "@earendil-works/pi-coding-agent": "*" },
      }),
      "extensions/plain/package.json": JSON.stringify({ name: "plain" }),
    }),
    quiet,
  );

  const greeted = Bun.spawnSync([
    process.execPath,
    join(dir, "extensions/greet/index.ts"),
  ]);

  expect(greeted.stdout.toString()).toBe("hello\n");

  const modules = await readdir(join(dir, "extensions/greet/node_modules"));

  expect(modules).toContain("greeting");
  expect(modules).not.toContain("@earendil-works");
});

test("names the extension whose npm packages don't install", async () => {
  const dir = join(root, "profile");

  const sync = async (): Promise<void> =>
    syncProfile(
      dir,
      "h1",
      profileOf("h1", {
        "extensions/greet/package.json": JSON.stringify({
          dependencies: { greeting: `git+file://${join(root, "missing")}` },
        }),
      }),
      quiet,
    );

  const said = "the npm dependencies of extensions/greet failed to install";

  expect(await failure(sync())).toContain(said);
  expect(await failure(sync())).toContain(said);
});

test("gives up on an extension's npm packages whose install never ends", async () => {
  const bin = join(root, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "npm"), "#!/bin/sh\nsleep 5\n", { mode: 0o755 });

  const env = { PATH: `${bin}:${process.env["PATH"] ?? ""}` };

  expect(await failure(installDependencies(root, env, 60))).toContain(
    "it took longer than",
  );
});

test("downloads a Profile only when its hash changed", async () => {
  const dir = join(root, "profile");
  let downloads = 0;

  const download = async (): Promise<ProfileFiles> => {
    downloads++;

    return profileOf("h1", { "AGENTS.md": "Be brief." })();
  };

  await syncProfile(dir, "h1", download, quiet);
  await syncProfile(dir, "h1", download, quiet);

  expect(downloads).toBe(1);
});

test("refuses a file outside the Profile's folder", async () => {
  const dir = join(root, "profile");

  expect(
    await failure(
      syncProfile(dir, "h1", profileOf("h1", { "../escape": "x" }), quiet),
    ),
  ).toContain("outside its folder");
});

test("installs a Profile's packages once, and again only after a failure", async () => {
  const dir = join(root, "profile");
  const kit = join(root, "kit");
  const installs: unknown[] = [];

  const log = (message: string, fields?: Record<string, unknown>): void => {
    if (message === "installing profile package") {
      installs.push(fields?.["source"]);
    }
  };

  const settings = JSON.stringify({ packages: [kit] });

  expect(
    await failure(
      syncProfile(
        dir,
        "h1",
        profileOf("h1", { "settings.json": settings }),
        log,
      ),
    ),
  ).toContain(`package ${kit} failed to install`);

  expect(await readdir(dir).catch(() => [])).not.toContain("settings.json");

  await mkdir(kit);

  for (const hash of ["h1", "h2"]) {
    await syncProfile(
      dir,
      hash,
      profileOf(hash, { "settings.json": settings }),
      log,
    );
  }

  expect(installs).toEqual([kit, kit]);

  expect(
    JSON.parse(await readFile(join(dir, "settings.json"), "utf8")),
  ).toEqual({ packages: [kit] });
});
