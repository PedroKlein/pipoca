import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type PluginTest,
  person,
  testPlugin,
  testSession,
} from "@pipoca/testing";
import { until } from "@pipoca/testing/until";
import { server } from "./server";
import { session } from "./session";

const tests: PluginTest[] = [];

beforeEach(() => {
  process.env["PIPOCA_WORKSPACE"] = "pod";
});

afterEach(async () => {
  delete process.env["PIPOCA_WORKSPACE"];
  await Promise.all(tests.splice(0).map(async (each) => each.close()));
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Ana",
      GIT_AUTHOR_EMAIL: "ana@example.com",
      GIT_COMMITTER_NAME: "Ana",
      GIT_COMMITTER_EMAIL: "ana@example.com",
    },
  }).trimEnd();
}

// A remote with one commit, and the Session's host.
async function setUp(config: Readonly<Record<string, unknown>> = {}) {
  const t = await testPlugin(server, {
    people: [{ id: "ana", name: "Ana" }],
    config,
  });

  tests.push(t);
  const host = await t.session({ owner: person("ana") });
  const remote = await mkdtemp(join(tmpdir(), "remote-"));
  const seed = await mkdtemp(join(tmpdir(), "seed-"));

  git(remote, "init", "--quiet", "--bare", "--initial-branch=main");
  git(seed, "clone", "--quiet", remote, ".");
  await writeFile(join(seed, ".gitignore"), "node_modules/\n");
  await writeFile(join(seed, "README.md"), "hello\n");
  await writeFile(join(seed, "old.txt"), "old\n");
  git(seed, "add", ".");
  git(seed, "commit", "--quiet", "-m", "first");
  git(seed, "push", "--quiet", "origin", "main");

  // A pod: a fresh clone and the Session part on it.
  const pod = async ({ beside = false } = {}) => {
    const cwd = await mkdtemp(join(tmpdir(), "pod-"));
    const checkout = beside ? join(cwd, "app") : cwd;

    await mkdir(checkout, { recursive: true });
    git(checkout, "clone", "--quiet", remote, ".");

    const part = await testSession(session, {
      cwd,
      config,
      checkouts: [{ path: checkout, base: git(checkout, "rev-parse", "HEAD") }],
      request: async (path, init) => host.api.raw(path, init),
    });

    const pi = { sessionManager: { getBranch: () => [] } };

    const start = async () => {
      await part.event("session_start", {}, pi);
      await part.event("before_agent_start", {}, pi);
    };

    return { cwd, part, start };
  };

  return { t, host, pod };
}

test("a new pod gets back the unfinished work the last one had", async () => {
  const { t, host, pod } = await setUp();
  const first = await pod();

  await first.start();
  await writeFile(join(first.cwd, "README.md"), "hello, world\n");
  git(first.cwd, "commit", "--quiet", "-am", "not pushed");
  await writeFile(join(first.cwd, "new.txt"), "new\n");
  await rm(join(first.cwd, "old.txt"));
  await writeFile(join(first.cwd, "README.md"), "hello, world!\n");
  await mkdir(join(first.cwd, "node_modules"));
  await writeFile(join(first.cwd, "node_modules", "dep.js"), "ignored\n");
  await first.part.event("agent_settled");
  await first.part.event("session_shutdown");

  // People see which files the snapshot keeps.
  await until(
    async () =>
      (
        await t
          .as("ana")
          .get<{ snapshots: unknown[] }>(`sessions/${host.id}/snapshots`)
      ).snapshots.length === 1,
  );

  expect(await t.as("ana").get(`sessions/${host.id}/snapshots`)).toMatchObject({
    snapshots: [
      {
        checkout: ".",
        changed: 3,
        changes: [
          { path: "README.md", change: "changed" },
          { path: "new.txt", change: "new" },
          { path: "old.txt", change: "deleted" },
        ],
      },
    ],
  });

  const second = await pod();

  await second.start();

  expect(git(second.cwd, "log", "-1", "--format=%s")).toBe("not pushed");

  expect(await readFile(join(second.cwd, "README.md"), "utf8")).toBe(
    "hello, world!\n",
  );

  expect(await readFile(join(second.cwd, "new.txt"), "utf8")).toBe("new\n");

  expect(git(second.cwd, "status", "--porcelain").split("\n").sort()).toEqual(
    [" D old.txt", " M README.md", "?? new.txt"].sort(),
  );

  expect(
    await readFile(join(second.cwd, "node_modules", "dep.js"), "utf8").catch(
      () => null,
    ),
  ).toBeNull();
});

test("a new pod gets back what lay beside the repositories, with one Pi cloned itself", async () => {
  const { t, host, pod } = await setUp();
  const first = await pod({ beside: true });

  await first.start();
  await mkdir(join(first.cwd, "notes", "node_modules"), { recursive: true });
  await writeFile(join(first.cwd, "notes", "plan.md"), "plan\n");
  await writeFile(join(first.cwd, "notes", "node_modules", "dep.js"), "dep\n");
  await mkdir(join(first.cwd, "cloned"));
  git(join(first.cwd, "cloned"), "init", "--quiet");
  await writeFile(join(first.cwd, "cloned", "a.txt"), "a\n");
  git(join(first.cwd, "cloned"), "add", ".");
  git(join(first.cwd, "cloned"), "commit", "--quiet", "-m", "by hand");
  await first.part.event("agent_settled");
  await first.part.event("session_shutdown");

  expect(await t.as("ana").get(`sessions/${host.id}/snapshots`)).toMatchObject({
    snapshots: [
      {
        checkout: "*",
        changed: 2,
        changes: [
          { path: "cloned/a.txt", change: "new" },
          { path: "notes/plan.md", change: "new" },
        ],
      },
    ],
  });

  const second = await pod({ beside: true });

  await second.start();

  expect((await readdir(second.cwd)).sort()).toEqual(
    ["cloned", "app", "notes"].sort(),
  );

  expect(await readFile(join(second.cwd, "notes", "plan.md"), "utf8")).toBe(
    "plan\n",
  );

  expect(git(join(second.cwd, "cloned"), "log", "-1", "--format=%s")).toBe(
    "by hand",
  );
});

test("what can be saved is kept when files beside the repositories can't be packed", async () => {
  const { t, host, pod } = await setUp();
  const { cwd, part, start } = await pod({ beside: true });
  const path = process.env["PATH"] ?? "";
  const tar = execFileSync("which", ["tar"], { encoding: "utf8" }).trim();

  const saved = async (script: string) => {
    const bin = await mkdtemp(join(tmpdir(), "bin-"));

    await writeFile(join(bin, "tar"), `#!/bin/sh\n${script}\n`, {
      mode: 0o755,
    });

    process.env["PATH"] = `${bin}:${path}`;

    try {
      await part.event("agent_settled");
      await part.event("session_shutdown");
    } finally {
      process.env["PATH"] = path;
    }

    const { snapshots } = await t.as("ana").get<{
      snapshots: { checkout: string }[];
    }>(`sessions/${host.id}/snapshots`);

    return snapshots.map(({ checkout }) => checkout);
  };

  await start();
  await writeFile(join(cwd, "app", "new.txt"), "new\n");
  await writeFile(join(cwd, "notes.txt"), "notes\n");

  // GNU tar packs the rest and exits with 2 when it can't read a file.
  expect(
    await saved(`${tar} "$@" || exit\n[ "$1" != -czf ] || exit 2`),
  ).toEqual(["*", "app"]);

  expect(await saved("exit 2")).toEqual(["app"]);
});

test("a checkout with nothing unfinished leaves no snapshot", async () => {
  const { t, host, pod } = await setUp();
  const first = await pod();

  await first.start();
  await writeFile(join(first.cwd, "new.txt"), "new\n");
  await first.part.event("agent_settled");

  await until(
    async () =>
      (
        await t
          .as("ana")
          .get<{ snapshots: unknown[] }>(`sessions/${host.id}/snapshots`)
      ).snapshots.length === 1,
  );

  await rm(join(first.cwd, "new.txt"));
  await first.part.event("session_shutdown");

  expect(await t.as("ana").get(`sessions/${host.id}/snapshots`)).toEqual({
    snapshots: [],
  });

  const second = await pod();

  await second.start();

  expect(git(second.cwd, "status", "--porcelain")).toBe("");
});

test("a snapshot over the limit isn't kept, and the Session says why", async () => {
  const { host, pod } = await setUp({ snapshots: { maxBytes: 10 } });
  const first = await pod();

  await first.start();
  await writeFile(join(first.cwd, "new.txt"), "new\n");
  await first.part.event("session_shutdown");
  await until(() => host.delivered().length === 1);

  expect(host.delivered()[0]?.text).toContain(
    "more than the 10 B kept when a pod exits",
  );

  const second = await pod();

  await second.start();

  expect(git(second.cwd, "status", "--porcelain")).toBe("");
});

test("off a pod, the work stays where it is and isn't sent", async () => {
  delete process.env["PIPOCA_WORKSPACE"];
  const { pod } = await setUp();
  const first = await pod();

  await first.start();
  await writeFile(join(first.cwd, "new.txt"), "new\n");
  await first.part.event("session_shutdown");
  process.env["PIPOCA_WORKSPACE"] = "pod";

  const second = await pod();

  await second.start();

  expect(git(second.cwd, "status", "--porcelain")).toBe("");
});
