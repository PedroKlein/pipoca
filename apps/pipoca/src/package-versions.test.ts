import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { definePlugin, defineServer } from "@pipoca/plugins";
import type { Profile, ProfileContent, Setup } from "@pipoca/protocol";
import { type GitHost, gitHost } from "./testdata/git-host";
import { json, testServer, type TestServer } from "./testdata/harness";

const run = promisify(execFile);
const before = process.env["npm_config_registry"];

let root: string;
let git: GitHost;
let registry: Bun.Server<undefined>;
let server: TestServer;
let commits: readonly [string, string];

const versions = ["1.4.2", "1.10.0", "2.0.0"];

// A version no package has, for the registry to answer with.
let strange: string | undefined;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "package-versions-"));
  git = await gitHost(() => root, "secret");

  registry = Bun.serve({
    port: 0,
    fetch: ({ url }) =>
      new URL(url).pathname === "/pi-lint"
        ? Response.json({
            name: "pi-lint",
            "dist-tags": { latest: strange ?? "2.0.0" },
            versions: Object.fromEntries(
              [strange ?? [], ...versions]
                .flat()
                .map((version) => [version, { name: "pi-lint", version }]),
            ),
          })
        : Response.json({}, { status: 404 }),
  });

  process.env["npm_config_registry"] = registry.url.href;

  const work = join(root, "work");
  await run("git", ["init", "-q", "-b", "main", work]);

  const commit = async (file: string): Promise<string> => {
    await writeFile(join(work, file), file);
    await run("git", ["add", "."], { cwd: work });

    await run(
      "git",
      [
        ...["-c", "user.name=t", "-c", "user.email=t@t.t"],
        ...["-c", "commit.gpgsign=false", "commit", "-qm", file],
      ],
      { cwd: work },
    );

    return (
      await run("git", ["rev-parse", "HEAD"], { cwd: work })
    ).stdout.trim();
  };

  const first = await commit("one");
  await run("git", ["tag", "v1"], { cwd: work });
  await run("git", ["tag", "20240101"], { cwd: work });
  await run("git", ["branch", "backup/main"], { cwd: work });
  commits = [first, await commit("two")];
  await run("git", ["clone", "-q", "--bare", work, join(root, "kit.git")]);

  server = testServer({
    servers: [
      defineServer(
        definePlugin({
          id: "host-logins",
          title: "Host logins",
          description: "",
        }),
        ({ provide }) => {
          provide.gitCredentials(() => [
            { host: `localhost:${String(git.port)}`, token: "secret" },
          ]);
        },
      ),
    ],
  });
});

afterEach(() => {
  strange = undefined;
  process.env["npm_config_registry"] = registry.url.href;
});

afterAll(async () => {
  if (before === undefined) {
    delete process.env["npm_config_registry"];
  } else {
    process.env["npm_config_registry"] = before;
  }

  await server.close();
  await registry.stop(true);
  await git.stop();
  await rm(root, { recursive: true, force: true });
});

const created = async (packages: ProfileContent["packages"]) =>
  json<Profile>(
    server.api("/api/profiles", { body: { name: "Kit", packages } }),
  );

const found = async (source: string) =>
  json<{ exact: string | null; newer: string | null }>(
    server.api(`/api/packages/versions?source=${encodeURIComponent(source)}`),
  );

test("writes down the version of a package saved without one", async () => {
  const kit = `git:https://localhost:${String(git.port)}/kit`;

  const { id, packages } = await created([
    "npm:pi-lint",
    { source: "npm:pi-lint@^1.0.0", skills: [] },
    "npm:pi-lint@1.4.2",
    kit,
    `${kit}@v1`,
    `${kit}#v1`,
    `${kit}@20240101`,
    `${kit}@main`,
    "./own",
  ]);

  expect(packages).toEqual([
    "npm:pi-lint@2.0.0",
    { source: "npm:pi-lint@1.10.0", skills: [] },
    "npm:pi-lint@1.4.2",
    `${kit}@${commits[1]}`,
    `${kit}@${commits[0]}`,
    `${kit}@${commits[0]}`,
    `${kit}@${commits[0]}`,
    `${kit}@${commits[1]}`,
    "./own",
  ]);

  for (const [method, path] of [
    ["PATCH", `/api/profiles/${id}`],
    ["PUT", "/api/me/profile-defaults"],
    ["PUT", "/api/settings/base-profile"],
  ] as const) {
    const saved = server.api(path, {
      method,
      body: { packages: ["npm:pi-lint"] },
    });

    expect(await json<ProfileContent>(saved)).toMatchObject({
      packages: ["npm:pi-lint@2.0.0"],
    });
  }
});

test("says which version a package installs and whether a newer one is out", async () => {
  const kit = `git:https://localhost:${String(git.port)}/kit`;

  expect(await found("npm:pi-lint")).toEqual({
    exact: "npm:pi-lint@2.0.0",
    newer: null,
  });

  expect(await found("npm:pi-lint@1.10.0")).toEqual({
    exact: "npm:pi-lint@1.10.0",
    newer: "npm:pi-lint@2.0.0",
  });

  expect(await found("npm:pi-lint@2.0.1")).toMatchObject({ newer: null });

  expect(await found(`${kit}@${commits[0]}`)).toEqual({
    exact: `${kit}@${commits[0]}`,
    newer: `${kit}@${commits[1]}`,
  });

  expect(await found(`${kit}@${commits[1].slice(0, 8)}`)).toMatchObject({
    newer: null,
  });

  expect(await found("./own")).toEqual({ exact: "./own", newer: null });
});

test("writes down the version of a package a setup brings without one, or doesn't take it", async () => {
  const kit = `git:https://localhost:${String(git.port)}/kit`;

  const [made] = await json<readonly { readonly profile: Profile }[]>(
    brought(["npm:pi-lint", `${kit}@20240101`]),
  );

  expect(made?.profile.packages).toEqual([
    "npm:pi-lint@2.0.0",
    `${kit}@${commits[0]}`,
  ]);

  const refused = await brought(["npm:pi-missing"]);

  expect(refused.status).toBe(400);
  expect(await refused.text()).toContain("which version of npm:pi-missing");
});

test("writes down the version of a package in a settings.json someone uploads", async () => {
  const { id } = await created([]);
  const settings = '{"theme":"dark","packages":["npm:pi-lint"]}';

  for (const path of [`/api/profiles/${id}`, "/api/settings/base-profile"]) {
    const saved = await server.api(`${path}/files`, {
      body: { files: { "settings.json": btoa(settings) } },
    });

    expect(saved.ok).toBe(true);

    expect(await json<ProfileContent>(server.api(path))).toMatchObject({
      packages: ["npm:pi-lint@2.0.0"],
      settings: { theme: "dark" },
    });
  }
});

test("keeps a package as written when nothing answers for it, or its name isn't one", async () => {
  const sources = [
    "npm:pi-missing",
    "npm:--registry=http://example.test",
    "npm:pi-lint@https://example.test/x.tgz",
  ];

  expect((await created(sources)).packages).toEqual(sources);

  strange = "https://example.test/x.tgz";
  expect((await created(["npm:pi-lint"])).packages).toEqual(["npm:pi-lint"]);

  process.env["npm_config_registry"] = "http://localhost:9";
  expect((await created(["npm:pi-lint"])).packages).toEqual(["npm:pi-lint"]);
});

async function brought(packages: readonly string[]): Promise<Response> {
  const archive = await new Bun.Archive(
    {
      "pipoca.json": JSON.stringify({ profiles: [{ name: "Kit", path: "a" }] }),
      "a/settings.json": JSON.stringify({ packages }),
    },
    { compress: "gzip" },
  ).bytes();

  const { url } = await json<{ url: string }>(
    fetch(new URL("/api/setups/uploads", server.url), {
      method: "POST",
      headers: { cookie: await server.signedIn() },
      body: archive,
    }),
  );

  const { commit } = await json<Setup>(
    server.api(`/api/setups?url=${encodeURIComponent(url)}`),
  );

  return server.api("/api/setups", {
    body: { url, commit, profiles: ["a"] },
  });
}
