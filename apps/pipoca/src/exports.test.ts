import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { definePlugin, defineServer } from "@pipoca/plugins";
import type {
  Exportable,
  ExportReview,
  PluginInfo,
  Profile,
  Setup,
} from "@pipoca/protocol";
import { type GitHost, gitHost } from "./testdata/git-host";
import { json, testServer, type TestServer } from "./testdata/harness";
import { secondUserCookie } from "./testdata/sign-in";

const run = promisify(execFile);

type Files = Readonly<Record<string, string>>;

let open: GitHost;
let closed: GitHost;
let root: string;
let server: TestServer;

const hostLogins = defineServer(
  definePlugin({ id: "host-logins", title: "Host logins", description: "" }),
  ({ provide }) => {
    provide.gitCredentials(() =>
      [open, closed].map(({ port }) => ({
        host: `localhost:${String(port)}`,
        token: "t",
      })),
    );
  },
);

let noteProfile = "";

// Shares one note, which names a Profile.
const notes = defineServer(
  definePlugin({ id: "notes", title: "Notes", description: "" }),
  ({ provide }) => {
    provide.sharing({
      list: (owner) =>
        owner === "team"
          ? []
          : [
              {
                id: "n1",
                name: "Café notes",
                without: "Without its author.",
                profiles: [noteProfile],
              },
            ],
      export: (_owner, id, profilePath) => ({
        "note.json": JSON.stringify({
          id,
          profile: profilePath(noteProfile) ?? null,
        }),
      }),
      read: () => ({ summary: "", value: null }),
    });
  },
);

// Has something to share, and can't say what.
const broken = defineServer(
  definePlugin({ id: "broken", title: "Broken", description: "" }),
  ({ provide }) => {
    provide.sharing({
      list: () => {
        throw new Error("no list");
      },
      export: () => ({}),
      read: () => ({ summary: "", value: null }),
    });
  },
);

beforeAll(async () => {
  const served = (): string => join(root, "served");

  open = await gitHost(served);
  closed = await gitHost(served, "t");
});

afterAll(async () => {
  await open.stop();
  await closed.stop();
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "exports-"));

  server = testServer({
    database: join(root, "server.db"),
    configDir: join(root, "config"),
    installed: { root: join(root, "plugins"), plugins: [] },
    servers: [hostLogins, notes, broken],
  });
});

afterEach(async () => {
  await server.close();
  await rm(root, { recursive: true, force: true });
});

test("an export has only what is picked, and imports back the same", async () => {
  const rules = await profile("House rules", { "AGENTS.md": "Small changes." });

  const reviewer = await profile(
    "Reviewer",
    { "AGENTS.md": "Review.", "skills/lint/SKILL.md": "Lint." },
    rules.id,
  );

  noteProfile = reviewer.id;

  expect(await exportables()).toMatchObject([
    { key: `profiles/${rules.id}`, name: "House rules", uses: [] },
    {
      key: `profiles/${reviewer.id}`,
      name: "Reviewer",
      uses: [{ key: `profiles/${rules.id}`, name: "House rules" }],
    },
    {
      key: "items/notes/n1",
      kind: "item",
      plugin: "notes",
      name: "Café notes",
      without: "Without its author.",
      uses: [{ key: `profiles/${reviewer.id}`, name: "Reviewer" }],
      files: [{ path: "note.json", text: '{"id":"n1","profile":null}' }],
    },
  ]);

  const picks = [
    `profiles/${rules.id}`,
    `profiles/${reviewer.id}`,
    "items/notes/n1",
  ];

  const { files, digest, repository } = await review(picks);

  expect(repository).toBeNull();

  expect(files.map(({ path }) => path).sort()).toEqual([
    "notes/cafe-notes/note.json",
    "pipoca.json",
    "profiles/house-rules/AGENTS.md",
    "profiles/reviewer/AGENTS.md",
    "profiles/reviewer/skills/lint/SKILL.md",
  ]);

  const archive = await server.api("/api/setups/exports/archives", {
    body: { picks, digest, notKeys: [] },
  });

  const { url } = await json<{ url: string }>(
    fetch(new URL("/api/setups/uploads", server.url), {
      method: "POST",
      headers: { cookie: await server.signedIn() },
      body: await archive.bytes(),
    }),
  );

  expect(await setupAt(url)).toMatchObject({
    profiles: [
      { name: "House rules", path: "profiles/house-rules", buildsOn: null },
      {
        name: "Reviewer",
        path: "profiles/reviewer",
        buildsOn: "profiles/house-rules",
      },
    ],
    items: [
      {
        plugin: "notes",
        name: "Café notes",
        files: [
          {
            path: "note.json",
            text: '{"id":"n1","profile":"profiles/reviewer"}',
          },
        ],
      },
    ],
  });
});

test("the key of an MCP server goes out as a name, and other keys stop the export", async () => {
  const { id } = await profile("Reviewer", {
    "mcp.json": JSON.stringify({
      mcpServers: {
        linear: { headers: { Authorization: "Bearer lin-secret-1" } },
        files: { command: "files", env: { MODE: "fast", API_KEY: "$OWN" } },
      },
    }),
    "skills/deploy/SKILL.md":
      "Deploy.\nUse DEPLOY_TOKEN=abc123def456ghi7 here.",
  });

  const picks = [`profiles/${id}`];
  const { files, replaced, suspects, digest } = await review(picks);

  expect(JSON.stringify(files)).not.toContain("lin-secret-1");

  expect(
    JSON.parse(files.find(({ path }) => path.endsWith("mcp.json"))?.text ?? ""),
  ).toEqual({
    mcpServers: {
      linear: { headers: { Authorization: "Bearer ${LINEAR_TOKEN}" } },
      files: { command: "files", env: { MODE: "fast", API_KEY: "$OWN" } },
    },
  });

  expect(replaced).toEqual([
    {
      key: `profiles/${id}`,
      path: "mcp.json",
      server: "linear",
      as: "LINEAR_TOKEN",
    },
  ]);

  expect(suspects).toMatchObject([
    { key: `profiles/${id}`, path: "skills/deploy/SKILL.md", line: 2 },
  ]);

  const download = async (notKeys: readonly string[]): Promise<number> =>
    (
      await server.api("/api/setups/exports/archives", {
        body: { picks, digest, notKeys },
      })
    ).status;

  expect(await download([])).toBe(400);
  expect(await download(suspects.map(({ hash }) => hash))).toBe(200);
});

test("exports to an empty repository, then only what changed, and leaves the rest alone", async () => {
  const url = await bare("mine", closed);

  const { id } = await profile("Reviewer", {
    "AGENTS.md": "Review.",
    "prompts/old.md": "Old.",
  });

  const picks = [`profiles/${id}`];
  const first = await review(picks, url);

  expect(first.repository).toMatchObject({
    commit: null,
    anyoneCanRead: false,
  });

  await send(picks, url, first);

  await commit("mine", {
    "README.md": "My setup.",
    "pipoca.json": JSON.stringify({
      note: "kept",
      templates: [{ name: "Node", path: "node.json" }],
      profiles: [{ name: "Hers", path: "hers" }, ...(await listedIn("mine"))],
    }),
    "hers/AGENTS.md": "Hers.",
  });

  await server.api(`/api/profiles/${id}/files/prompts/old.md`, {
    method: "DELETE",
  });

  await upload(id, { "AGENTS.md": "Review twice." });

  const second = await review(picks, url);

  expect(second.repository?.changes).toEqual([
    {
      path: "profiles/reviewer/AGENTS.md",
      before: "Review.",
      after: "Review twice.",
    },
    { path: "profiles/reviewer/prompts/old.md", before: "Old.", after: null },
  ]);

  await send(picks, url, second);

  expect(await filesIn("mine")).toEqual([
    "README.md",
    "hers/AGENTS.md",
    "pipoca.json",
    "profiles/reviewer/AGENTS.md",
  ]);

  expect(await git("mine", "log", "--format=%s %an")).toBe(
    "Export from Pipoca Pipoca\nBy hand t\nExport from Pipoca Pipoca\n",
  );

  const nothing = await review(picks, url);
  expect(nothing.repository?.changes).toEqual([]);
});

test("the team's Profile and a person's of one name stay apart in a repository", async () => {
  const url = await bare("setup", closed);
  const mine = await profile("Reviewer", { "AGENTS.md": "Mine." });

  const ours = await json<Profile>(
    server.api("/api/profiles", { body: { name: "Reviewer", team: true } }),
  );

  await upload(ours.id, { "AGENTS.md": "Ours." });

  for (const [key, team] of [
    [`profiles/${mine.id}`, false],
    [`profiles/${ours.id}`, true],
  ] as const) {
    await send([key], url, await review([key], url, team), team);
  }

  expect((await listedIn("setup")).map(({ path }) => path)).toEqual([
    "profiles/reviewer",
    "profiles/reviewer-2",
  ]);
});

test("exporting one Profile again keeps its link, its folder under a new name, and what someone added", async () => {
  const url = await bare("mine", open);
  const base = await profile("Base", { "AGENTS.md": "Base." });
  const top = await profile("Top", { "AGENTS.md": "Top." }, base.id);
  const twin = await profile("Top", { "AGENTS.md": "Twin." });
  const all = [base, top, twin].map(({ id }) => `profiles/${id}`);

  await send(all, url, await review(all, url));

  const profiles = await listedIn("mine");

  await commit("mine", {
    "pipoca.json": JSON.stringify({
      profiles: profiles.map((each) => ({ ...each, note: "kept" })),
    }),
  });

  const renamed = await server.api(`/api/profiles/${top.id}`, {
    method: "PATCH",
    body: { name: "Peak" },
  });

  expect(renamed.ok).toBe(true);
  await upload(twin.id, { "AGENTS.md": "Twin, edited." });

  const picks = [`profiles/${top.id}`, `profiles/${twin.id}`];
  const again = await review(picks, url);

  expect(again.repository?.changes.map(({ path }) => path)).toEqual([
    "pipoca.json",
    "profiles/top-2/AGENTS.md",
  ]);

  await send(picks, url, again);

  expect(await listedIn("mine")).toMatchObject([
    { name: "Base", path: "profiles/base", note: "kept" },
    {
      name: "Peak",
      path: "profiles/top",
      buildsOn: "profiles/base",
      note: "kept",
    },
    { name: "Top", path: "profiles/top-2", note: "kept" },
  ]);
});

test("writes files as they were shown, whatever the repository says of them", async () => {
  const url = await bare("mine", open);

  await commit("mine", {
    ".gitattributes": "* text eol=lf\n*.md ident\n",
    ".gitignore": "*.md\n",
  });

  const text = "One\r\nTwo $Id: abc $\r\n";
  const { id } = await profile("Reviewer", { "AGENTS.md": text });
  const picks = [`profiles/${id}`];

  await send(picks, url, await review(picks, url));

  expect(await git("mine", "show", "main:profiles/reviewer/AGENTS.md")).toBe(
    text,
  );

  expect((await review(picks, url)).repository?.changes).toEqual([]);
});

test("sends nothing when the repository or what is picked changed since", async () => {
  const url = await bare("mine", open);
  const { id } = await profile("Reviewer", { "AGENTS.md": "Review." });
  const picks = [`profiles/${id}`];

  const before = await review(picks, url);
  expect(before.repository?.anyoneCanRead).toBe(true);

  await upload(id, { "AGENTS.md": "Other." });
  expect((await sent(picks, url, before)).status).toBe(409);

  const again = await review(picks, url);
  await commit("mine", { "README.md": "Hi." });
  expect((await sent(picks, url, again)).status).toBe(409);
});

test("doesn't write over a folder it didn't make, or through a link", async () => {
  const url = await bare("mine", open);
  const { id } = await profile("Reviewer", { "AGENTS.md": "Review." });
  const picks = [`profiles/${id}`];

  await commit("mine", { "profiles/reviewer/notes.md": "Mine." });

  const beside = await review(picks, url);

  expect(beside.repository?.changes.map(({ path }) => path)).toEqual([
    "pipoca.json",
    "profiles/reviewer-2/AGENTS.md",
  ]);

  await commit(
    "mine",
    {
      "pipoca.json": JSON.stringify({
        profiles: [{ name: "Reviewer", path: "out/reviewer" }],
      }),
    },
    { out: tmpdir() },
  );

  const linked = await server.api("/api/setups/exports/reviews", {
    body: { picks, url },
  });

  expect(linked.status).toBe(400);
  expect(await linked.text()).toContain("out in the repository is a link");

  const flat = await bare("flat", open);
  await commit("flat", { profiles: "A file." });

  const blocked = await server.api("/api/setups/exports/reviews", {
    body: { picks, url: flat },
  });

  expect(blocked.status).toBe(400);

  expect(await blocked.text()).toContain(
    "profiles in the repository is a file",
  );
});

test("exports only to a host the person has a login for", async () => {
  const { id } = await profile("Reviewer", { "AGENTS.md": "Review." });

  for (const url of [
    "https://example.com/me/setup.git",
    "ssh://git@example.com/me/setup.git",
    "not a url",
  ]) {
    const refused = await server.api("/api/setups/exports/reviews", {
      body: { picks: [`profiles/${id}`], url },
    });

    expect(refused.status).toBe(400);
  }
});

test("an admin exports plugins and what is the team's, and nobody else can", async () => {
  const made = await json<Profile>(
    server.api("/api/profiles", { body: { name: "Shared", team: true } }),
  );

  await upload(made.id, { "AGENTS.md": "Ours." });

  const mine = await profile("Mine", { "AGENTS.md": "Mine." });

  expect((await exportables(true)).map(({ name }) => name)).toContain("Shared");

  expect((await exportables()).map(({ name }) => name)).not.toContain("Shared");

  const cookie = await secondUserCookie(server, join(root, "server.db"));

  const asOther = async (path: string, body?: unknown): Promise<Response> =>
    fetch(new URL(path, server.url), {
      headers: { cookie, "content-type": "application/json" },
      ...(body !== undefined && {
        method: "POST",
        body: JSON.stringify(body),
      }),
    });

  expect((await asOther("/api/setups/exports?team=true")).status).toBe(403);

  const theirs = await json<Exportable[]>(asOther("/api/setups/exports"));
  expect(theirs.map(({ kind }) => kind)).toEqual(["item"]);

  for (const key of [`profiles/${mine.id}`, "plugins/kit"]) {
    const refused = await asOther("/api/setups/exports/reviews", {
      picks: [key],
    });

    expect(refused.status).toBe(400);
  }
});

test("a plugin from a repository goes out as its address at its commit", async () => {
  const kit = await bare("kit", open);

  await commit("kit", {
    "package.json": JSON.stringify({
      pipoca: { id: "kit", entry: "server.ts" },
    }),
    "server.ts": "",
  });

  const { installedFrom } = await json<PluginInfo>(
    server.api("/api/plugins", { body: { url: kit } }),
  );

  const { files } = await review(["plugins/kit"]);
  const at = `${kit}#${installedFrom?.pinned ?? ""}`;

  expect(files.map(({ path }) => path)).toEqual(["pipoca.json"]);
  expect(JSON.parse(files[0]?.text ?? "")).toEqual({ plugins: [{ url: at }] });
});

test("a plugin put here by hand goes out as its files, without what it was built from", async () => {
  const folder = join(root, "plugins", "board");

  const { url } = await json<{ url: string }>(
    fetch(new URL("/api/setups/uploads", server.url), {
      method: "POST",
      headers: { cookie: await server.signedIn() },
      body: await new Bun.Archive(
        {
          "board/package.json": JSON.stringify({
            pipoca: { id: "board", entry: "server.ts" },
          }),
          "board/server.ts": "export {};",
        },
        { compress: "gzip" },
      ).bytes(),
    }),
  );

  await server.api("/api/setups/plugins", {
    body: { url, commit: (await setupAt(url)).commit, path: "board" },
  });

  await write(folder, {
    ".build/web.js": "",
    "node_modules/x/index.js": "",
    "web/node_modules/x/index.js": "",
  });

  await symlink(join(root, "server.db"), join(folder, "notes.txt"));
  await symlink(join(root, "missing"), join(folder, "gone.txt"));

  expect(await exportables()).toMatchObject([
    { kind: "item" },
    { key: "plugins/board", files: [] },
  ]);

  const { files } = await review(["plugins/board"]);

  expect(files.map(({ path }) => path)).toEqual([
    "pipoca.json",
    "plugins/board/package.json",
    "plugins/board/server.ts",
  ]);
});

async function profile(
  name: string,
  files: Files,
  buildsOn?: string,
): Promise<Profile> {
  const made = await json<Profile>(
    server.api("/api/profiles", { body: { name, buildsOn } }),
  );

  await upload(made.id, files);

  return made;
}

async function upload(id: string, files: Files): Promise<void> {
  const saved = await server.api(`/api/profiles/${id}/files`, {
    body: {
      files: Object.fromEntries(
        Object.entries(files).map(([path, text]) => [path, btoa(text)]),
      ),
    },
  });

  expect(saved.ok).toBe(true);
}

async function exportables(team = false): Promise<readonly Exportable[]> {
  return json(server.api(`/api/setups/exports?team=${String(team)}`));
}

async function review(
  picks: readonly string[],
  url?: string,
  team = false,
): Promise<ExportReview> {
  return json(
    server.api("/api/setups/exports/reviews", { body: { picks, url, team } }),
  );
}

async function sent(
  picks: readonly string[],
  url: string,
  { digest, repository }: ExportReview,
  team = false,
): Promise<Response> {
  return server.api("/api/setups/exports", {
    body: {
      picks,
      url,
      team,
      digest,
      commit: repository?.commit ?? null,
      notKeys: [],
    },
  });
}

async function send(
  picks: readonly string[],
  url: string,
  reviewed: ExportReview,
  team = false,
): Promise<void> {
  const answer = await sent(picks, url, reviewed, team);

  expect([answer.status, await answer.text()]).toEqual([
    201,
    expect.stringContaining("commit") as string,
  ]);
}

async function setupAt(url: string): Promise<Setup> {
  return json(server.api(`/api/setups?url=${encodeURIComponent(url)}`));
}

async function bare(name: string, host: GitHost): Promise<string> {
  const folder = join(root, "served", `${name}.git`);

  await run("git", ["init", "-q", "--bare", "-b", "main", folder]);
  await run("git", ["-C", folder, "config", "http.receivepack", "true"]);

  await run("git", [
    "-C",
    folder,
    "config",
    "uploadpack.allowAnySHA1InWant",
    "true",
  ]);

  return `https://localhost:${String(host.port)}/${name}.git`;
}

async function commit(
  name: string,
  files: Files,
  links: Files = {},
): Promise<void> {
  const work = await mkdtemp(join(root, "work-"));
  const served = join(root, "served", `${name}.git`);

  await run("git", ["clone", "-q", served, work]);
  await write(work, files);

  for (const [path, to] of Object.entries(links)) {
    await symlink(to, join(work, path));
  }

  await run("git", ["-C", work, "add", "-A"]);

  await run("git", [
    "-C",
    work,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "By hand",
  ]);

  await run("git", ["-C", work, "push", "-q", "origin", "HEAD:main"]);
}

async function write(folder: string, files: Files): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), text);
  }
}

async function git(name: string, ...args: readonly string[]): Promise<string> {
  const { stdout } = await run("git", [
    "-C",
    join(root, "served", `${name}.git`),
    ...args,
  ]);

  return stdout;
}

async function listedIn(
  name: string,
): Promise<readonly Readonly<Record<string, string>>[]> {
  const { profiles } = JSON.parse(
    await git(name, "show", "main:pipoca.json"),
  ) as { readonly profiles: readonly Readonly<Record<string, string>>[] };

  return profiles;
}

async function filesIn(name: string): Promise<readonly string[]> {
  return (await git(name, "ls-tree", "-r", "--name-only", "main"))
    .trim()
    .split("\n");
}
