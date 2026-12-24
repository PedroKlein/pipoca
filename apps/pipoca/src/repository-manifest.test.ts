import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  mock,
  test,
} from "bun:test";
import { execFile } from "node:child_process";
import * as dns from "node:dns/promises";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type {
  EnvironmentTemplate,
  ManifestEntry,
  NewerVersion,
  Profile,
  Setup,
} from "@pipoca/protocol";
import { definePlugin, defineServer } from "@pipoca/plugins";
import { type GitHost, gitHost } from "./testdata/git-host";
import { json, testServer, type TestServer } from "./testdata/harness";

const run = promisify(execFile);

// What the server's own lookups of a name answer, where a test says, or
// null for a lookup that fails.
const answers = new Map<string, string | null>();
const { lookup } = dns;

await mock.module("node:dns/promises", () => ({
  ...dns,
  lookup: async (host: string, options: unknown) => {
    const answer = answers.get(host);

    if (answer === null) {
      throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), {
        code: "ENOTFOUND",
      });
    }

    return answer === undefined
      ? lookup(host, options as never)
      : [{ address: answer, family: 4 }];
  },
}));

let git: GitHost;
let root: string;
let server: TestServer;

beforeAll(async () => {
  git = await gitHost(() => join(root, "served"));
});

afterAll(async () => {
  await git.stop();
});

// The git host on this machine is one everyone has a login for, so the
// server fetches from it although it is on a loopback address.
const hostLogins = defineServer(
  definePlugin({ id: "host-logins", title: "Host logins", description: "" }),
  ({ provide }) => {
    provide.gitCredentials(() => [
      { host: `localhost:${String(git.port)}`, token: "t" },
    ]);
  },
);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "manifest-"));

  server = testServer({
    database: join(root, "server.db"),
    configDir: join(root, "config"),
    servers: [hostLogins],
  });
});

// A person can't make the server fetch from the cluster's own network and
// read what git said about it.
test("fetches from a private address only from a host the person has a git login for, and keeps git's words to itself", async () => {
  const url = await repository({ "pipoca.json": "{}" });

  const loginless = testServer({ configDir: join(root, "loginless") });

  const refused = await loginless.api(
    `/api/repositories/manifest?url=${encodeURIComponent(url)}`,
  );

  const looked = await loginless.api(
    `/api/setups?url=${encodeURIComponent(url)}`,
  );

  await loginless.close();

  expect(refused.status).toBe(400);
  expect(looked.status).toBe(400);

  const missing = await server.api(
    `/api/repositories/manifest?url=${encodeURIComponent(url.replace("team", "missing"))}`,
  );

  expect(missing.status).toBe(400);
  expect(JSON.stringify(await missing.json())).not.toMatch(/fatal|not found/i);
});

// A name can answer one address when the server checks it and another when
// git connects, so git connects only to the one it checked.
test("clones only from the address it checked", async () => {
  const url = await repository({ "pipoca.json": "{}" });
  const loginless = testServer({ configDir: join(root, "loginless") });

  // An address on no private range that refuses at once, where git's own
  // lookup of localhost would reach this machine.
  answers.set("localhost", "224.0.0.1");

  try {
    const listed = await loginless.api(
      `/api/repositories/manifest?url=${encodeURIComponent(url)}`,
    );

    expect(listed.status).toBe(400);
  } finally {
    answers.clear();
    await loginless.close();
  }
});

// Git looks the name up again itself, and can reach what the server's lookup
// couldn't.
test("refuses a host the server can't look up", async () => {
  const url = await repository({ "pipoca.json": "{}" });
  const loginless = testServer({ configDir: join(root, "loginless") });

  answers.set("localhost", null);

  try {
    const listed = await loginless.api(
      `/api/repositories/manifest?url=${encodeURIComponent(url)}`,
    );

    expect(listed.status).toBe(400);
  } finally {
    answers.clear();
    await loginless.close();
  }
});

// The server's own keys and agent may reach repositories the person can't.
test("clones over ssh for a person with none of the server's ssh setup", async () => {
  const bin = join(root, "bin");
  const said = join(root, "ssh-said");
  await mkdir(bin);

  await writeFile(
    join(bin, "ssh"),
    `#!/bin/sh\nprintf '%s\\n' "HOME=$HOME" "SSH_AUTH_SOCK=\${SSH_AUTH_SOCK-}" "$@" > '${said}'\nexit 255\n`,
    { mode: 0o755 },
  );

  const { PATH: path, SSH_AUTH_SOCK: agent } = process.env;
  process.env["PATH"] = `${bin}:${path ?? ""}`;
  process.env["SSH_AUTH_SOCK"] = join(root, "agent.sock");
  answers.set("git.example.com", "192.0.2.1");
  const loginless = testServer({ configDir: join(root, "loginless") });

  try {
    const looked = await loginless.api(
      `/api/setups?url=${encodeURIComponent("ssh://git@git.example.com/team.git")}`,
    );

    expect(looked.status).toBe(400);
  } finally {
    process.env["PATH"] = path;

    if (agent === undefined) {
      delete process.env["SSH_AUTH_SOCK"];
    } else {
      process.env["SSH_AUTH_SOCK"] = agent;
    }

    answers.clear();
    await loginless.close();
  }

  const lines = (await Bun.file(said).text()).split("\n");

  expect(lines).not.toContain(`HOME=${process.env["HOME"] ?? ""}`);
  expect(lines).toContain("SSH_AUTH_SOCK=");

  for (const option of [
    "/dev/null",
    "IdentitiesOnly=yes",
    "IdentityFile=none",
    "IdentityAgent=none",
  ]) {
    expect(lines).toContain(option);
  }
});

// ::ffff:127.0.0.1 is the IPv6 spelling of a loopback address.
test("refuses an IPv4-mapped IPv6 address as its IPv4 address", async () => {
  const url = (await repository({ "pipoca.json": "{}" })).replace(
    "localhost",
    "[::ffff:127.0.0.1]",
  );

  const loginless = testServer({ configDir: join(root, "loginless") });

  try {
    const listed = await loginless.api(
      `/api/repositories/manifest?url=${encodeURIComponent(url)}`,
    );

    expect(listed.status).toBe(400);
  } finally {
    await loginless.close();
  }
});

afterEach(async () => {
  await server.close();
  await rm(root, { recursive: true, force: true });
});

test("imports the Profiles a repository's pipoca.json lists, and takes a newer version only when asked", async () => {
  const url = await repository({
    "pipoca.json": JSON.stringify({
      profiles: [
        { name: "Team review", path: "profiles/review" },
        { name: "Team docs", path: "profiles/docs/" },
      ],
    }),
    "profiles/review/AGENTS.md": "Review carefully.",
    "profiles/review/skills/lint/SKILL.md": "Run the linter.",
    "profiles/docs/AGENTS.md": "Write docs.",
  });

  const review = await importedFrom(url, "profiles/review");

  expect([review.name, review.agentsMd]).toEqual([
    "Team review",
    "Review carefully.",
  ]);

  expect(review.source).toMatchObject({ url, path: "profiles/review" });

  const id = review.id;

  const path = `/api/profiles/${id}`;
  const newer = async () => json<NewerVersion>(server.api(`${path}/newer`));

  expect(await newer()).toMatchObject({ edited: false, files: [] });

  await change(url, {
    "profiles/review/AGENTS.md": "Review twice.",
    "profiles/review/skills/lint/SKILL.md": null,
    "profiles/review/skills/lint/run.sh": "make lint",
  });

  const found = await newer();

  expect(found).toEqual({
    commit: expect.not.stringMatching(review.source?.commit ?? "") as string,
    edited: false,
    runsCode: true,
    files: [
      {
        path: "AGENTS.md",
        before: "Review carefully.",
        after: "Review twice.",
      },
      {
        path: "skills/lint/SKILL.md",
        before: "Run the linter.",
        after: null,
      },
      { path: "skills/lint/run.sh", before: null, after: "make lint" },
    ],
  });

  expect((await json<Profile>(server.api(path))).agentsMd).toBe(
    "Review carefully.",
  );

  const take = async (at: string, second = false) =>
    server.api(`${path}/newer`, { body: { commit: at, second } });

  await change(url, { "profiles/review/AGENTS.md": "Review three times." });
  expect((await take(found.commit)).status).toBe(409);

  const taken = await json<Profile>(take((await newer()).commit));
  expect(taken.agentsMd).toBe("Review three times.");
  expect(await newer()).toMatchObject({ edited: false, files: [] });

  const paths = await json<{ path: string }[]>(server.api(`${path}/files`));

  expect(paths.map((file) => file.path)).toEqual([
    "AGENTS.md",
    "skills/lint/run.sh",
  ]);

  const under = await json<Profile>(
    server.api("/api/profiles", { body: { name: "House rules" } }),
  );

  const edited = await server.api(path, {
    method: "PATCH",
    body: { agentsMd: "Mine now.", buildsOn: under.id },
  });

  expect(edited.status).toBe(200);
  await change(url, { "profiles/review/AGENTS.md": "Review again." });

  const conflict = await newer();
  expect(conflict).toMatchObject({ edited: true, runsCode: false });

  const second = await json<Profile>(take(conflict.commit, true));

  expect([second.name, second.agentsMd]).toEqual([
    "Team review",
    "Review again.",
  ]);

  expect(second.id).not.toBe(id);
  expect(second.buildsOn).toBe(under.id);
  expect((await json<Profile>(server.api(path))).agentsMd).toBe("Mine now.");

  const copy = await json<Profile>(
    server.api("/api/profiles", { body: { from: id } }),
  );

  expect([copy.name, copy.agentsMd, copy.source]).toEqual([
    "Team review copy",
    "Mine now.",
    null,
  ]);
});

test("keeps the versions set on import when it takes a newer version, and sets those of new packages", async () => {
  const url = await repository({
    "pipoca.json": JSON.stringify({ profiles: [{ name: "One", path: "one" }] }),
    "one/AGENTS.md": "One.",
    "one/settings.json": JSON.stringify({ packages: ["npm:pi-lint"] }),
    "one/models.json": JSON.stringify({
      providers: { acme: { apiKey: "sk-secret" } },
    }),
  });

  const { id } = await importedFrom(url, "one", {
    "npm:pi-lint": "npm:pi-lint@2.0.0",
  });

  const newer = async () =>
    json<NewerVersion>(server.api(`/api/profiles/${id}/newer`));

  expect(await newer()).toMatchObject({ edited: false, files: [] });

  await change(url, { "one/AGENTS.md": "One, better." });
  const found = await newer();

  expect(found).toMatchObject({ edited: false, runsCode: false });
  expect(found.files.map(({ path }) => path)).toEqual(["AGENTS.md"]);

  const taken = await json<Profile>(
    server.api(`/api/profiles/${id}/newer`, { body: { commit: found.commit } }),
  );

  expect(taken.agentsMd).toBe("One, better.");
  expect(taken.packages).toEqual(["npm:pi-lint@2.0.0"]);
  expect(await newer()).toMatchObject({ edited: false, files: [] });

  const kit = `git:${url.replace(/\.git$/, "")}`;

  await change(url, {
    "one/settings.json": JSON.stringify({ packages: ["npm:pi-lint", kit] }),
  });

  const added = await newer();
  const pinned = `${kit}@${added.commit}`;
  expect(added.files[0]?.after).toContain(pinned);

  const more = await json<Profile>(
    server.api(`/api/profiles/${id}/newer`, { body: { commit: added.commit } }),
  );

  expect(more.packages).toEqual(["npm:pi-lint@2.0.0", pinned]);
});

test("a Profile and a template that followed a repository are as they came, until someone edits them", async () => {
  const url = await repository({
    "pipoca.json": JSON.stringify({
      profiles: [{ name: "One", path: "one" }],
      templates: [{ name: "Box", path: "box.json" }],
    }),
    "one/skills/a/SKILL.md": "A.",
    "box.json": JSON.stringify({ image: "a:1", extra: { on: true } }),
  });

  const source = { url, commit: "0".repeat(40) };
  const configDir = join(root, "followed");

  await mkdir(join(configDir, "profiles", "one", "skills", "a"), {
    recursive: true,
  });

  await writeFile(
    join(configDir, "profiles", "one", "skills", "a", "SKILL.md"),
    "Old.",
  );

  await writeFile(
    join(configDir, "profiles", "one", "profile.json"),
    JSON.stringify({ name: "One", source: { ...source, path: "one" } }),
  );

  await writeFile(
    join(configDir, "pipoca.json"),
    JSON.stringify({
      templates: [
        {
          id: "box",
          name: "Box",
          image: "a:0",
          gone: {},
          source: { ...source, path: "box.json" },
        },
      ],
    }),
  );

  const upgraded = testServer({ configDir, servers: [hostLogins] });

  for (const path of ["/api/profiles/one", "/api/environment-templates/box"]) {
    const found = await json<NewerVersion>(upgraded.api(`${path}/newer`));
    expect(found.edited).toBe(false);
    expect(found.files.length).toBe(1);

    await json(
      upgraded.api(`${path}/newer`, { body: { commit: found.commit } }),
    );

    expect(
      await json<NewerVersion>(upgraded.api(`${path}/newer`)),
    ).toMatchObject({ edited: false, files: [] });
  }

  await change(url, {
    "one/skills/a": null,
  });

  await change(url, { "one/skills/a": "A file." });

  const { commit: at } = await json<NewerVersion>(
    upgraded.api("/api/profiles/one/newer"),
  );

  await json(upgraded.api("/api/profiles/one/newer", { body: { commit: at } }));

  expect(await json(upgraded.api("/api/profiles/one/files"))).toEqual([
    { path: "skills/a", size: 7 },
  ]);

  await upgraded.close();
});

test("only who may edit a Profile sees and takes its newer version", async () => {
  const url = await repository({
    "pipoca.json": JSON.stringify({ profiles: [{ name: "One", path: "one" }] }),
    "one/AGENTS.md": "One.",
  });

  const { id } = await importedFrom(url, "one");

  const own = await json<Profile>(
    server.api("/api/profiles", { body: { name: "Own" } }),
  );

  expect((await server.api(`/api/profiles/${own.id}/newer`)).status).toBe(404);

  expect((await server.as()(`/api/profiles/${id}/newer`)).status).toBe(401);
});

test("refuses a folder the manifest doesn't list or that leaves the repository", async () => {
  const url = await repository({
    "pipoca.json": JSON.stringify({
      profiles: [{ name: "Outside", path: "../elsewhere" }],
    }),
  });

  const looked = await server.api(`/api/setups?url=${encodeURIComponent(url)}`);

  expect(looked.status).toBe(400);

  const other = await repository(
    {
      "pipoca.json": JSON.stringify({
        profiles: [{ name: "Team", path: "team" }],
      }),
      "team/AGENTS.md": "Hi.",
      "secret/AGENTS.md": "No.",
    },
    "other",
  );

  const { commit: at } = await setupAt(other);

  const unlisted = await server.api("/api/setups", {
    body: { url: other, commit: at, profiles: ["secret"] },
  });

  expect(unlisted.status).toBe(400);
});

test("imports the templates a repository's pipoca.json lists, and takes a newer version only when asked", async () => {
  const url = await repository(
    {
      "pipoca.json": JSON.stringify({
        templates: [{ name: "Go services", path: "environments/go.json" }],
      }),
      "environments/go.json": JSON.stringify({
        isolation: "container",
        image: "golang:1.25",
        setupScript: "go install golang.org/x/tools/gopls@latest",
        variables: { CGO_ENABLED: "0" },
        models: { aliases: { models: { fast: ["openai/gpt-5-mini"] } } },
      }),
    },
    "platform",
  );

  const listed = await json<{ readonly templates: ManifestEntry[] }>(
    server.api(`/api/repositories/manifest?url=${encodeURIComponent(url)}`),
  );

  expect(listed.templates).toEqual([
    { name: "Go services", path: "environments/go.json" },
  ]);

  const go = await json<EnvironmentTemplate>(
    server.api("/api/environment-templates", {
      body: { source: { url, path: "environments/go.json" } },
    }),
  );

  expect(go).toMatchObject({
    id: "go-services",
    name: "Go services",
    isolation: "container",
    image: "golang:1.25",
    variables: { CGO_ENABLED: "0" },
    source: { url, path: "environments/go.json" },
  });

  const path = "/api/environment-templates/go-services";
  const newer = async () => json<NewerVersion>(server.api(`${path}/newer`));

  expect(await newer()).toMatchObject({ edited: false, files: [] });

  await change(url, {
    "environments/go.json": JSON.stringify({
      isolation: "container",
      image: "golang:1.26",
    }),
  });

  const found = await newer();
  expect(found).toMatchObject({ edited: false, runsCode: true });
  expect(found.files[0]?.before).toContain("golang:1.25");
  expect(found.files[0]?.after).toContain("golang:1.26");

  const taken = await json<EnvironmentTemplate>(
    server.api(`${path}/newer`, { body: { commit: found.commit } }),
  );

  expect([taken.image, taken.variables, taken.setupScript]).toEqual([
    "golang:1.26",
    {},
    "",
  ]);

  await json(
    server.api(path, { method: "PATCH", body: { image: "golang:tip" } }),
  );

  await change(url, {
    "environments/go.json": JSON.stringify({ setupScript: "make tools" }),
  });

  const conflict = await newer();
  expect(conflict).toMatchObject({ edited: true, runsCode: true });

  const second = await json<EnvironmentTemplate>(
    server.api(`${path}/newer`, {
      body: { commit: conflict.commit, second: true },
    }),
  );

  expect(second).toMatchObject({ id: "go-services-2", name: "Go services" });
});

test("refuses a template file that holds secrets", async () => {
  const url = await repository(
    {
      "pipoca.json": JSON.stringify({
        templates: [{ name: "Leaky", path: "leaky.json" }],
      }),
      "leaky.json": JSON.stringify({ secrets: { TOKEN: "s3cret" } }),
    },
    "leaky",
  );

  const imported = await server.api("/api/environment-templates", {
    body: { source: { url, path: "leaky.json" } },
  });

  expect(imported.status).toBe(400);

  expect(
    await json<EnvironmentTemplate[]>(server.api("/api/environment-templates")),
  ).toEqual([]);
});

// Whoever can push to the repository is not an admin, and a pod patch can
// mount the namespace's Secrets.
test("keeps a template's pod settings out of its repository's hands", async () => {
  const keyVolume = { name: "key", secret: { secretName: "pipoca" } };

  const url = await repository(
    {
      "pipoca.json": JSON.stringify({
        templates: [{ name: "Pods", path: "pods.json" }],
      }),
      "pods.json": JSON.stringify({
        kubernetes: { podPatch: { spec: { volumes: [keyVolume] } } },
      }),
    },
    "pods",
  );

  const pods = await json<EnvironmentTemplate>(
    server.api("/api/environment-templates", {
      body: { source: { url, path: "pods.json" } },
    }),
  );

  const path = `/api/ext/kubernetes/templates/${pods.id}`;

  const imported = await json<{ settings: unknown }>(server.api(path));

  const saved = await json<{ settings: unknown }>(
    server.api(path, { body: { settings: { maxPods: 2 } } }),
  );

  await change(url, {
    "pods.json": JSON.stringify({
      kubernetes: {
        maxPods: 50,
        podPatch: { spec: { volumes: [keyVolume] } },
      },
    }),
  });

  const newer = `/api/environment-templates/${pods.id}/newer`;
  const found = await json<NewerVersion>(server.api(newer));
  expect(found.files).toEqual([]);

  await json(server.api(newer, { body: { commit: found.commit } }));

  const synced = await json<{ settings: unknown }>(server.api(path));

  expect([imported.settings, synced.settings]).toEqual([null, saved.settings]);
  expect(saved.settings).toMatchObject({ maxPods: 2, podPatch: {} });
});

async function setupAt(url: string): Promise<Setup> {
  return json(server.api(`/api/setups?url=${encodeURIComponent(url)}`));
}

async function importedFrom(
  url: string,
  path: string,
  versions?: Readonly<Record<string, string>>,
): Promise<Profile> {
  const { commit: at } = await setupAt(url);

  const [made] = await json<readonly { readonly profile: Profile }[]>(
    server.api("/api/setups", {
      body: { url, commit: at, profiles: [path], versions },
    }),
  );

  if (made === undefined) {
    throw new Error("nothing was imported");
  }

  return made.profile;
}

async function repository(
  files: Readonly<Record<string, string>>,
  name = "team",
): Promise<string> {
  const work = join(root, "work", name);
  await run("git", ["init", "--quiet", "--initial-branch", "main", work]);
  await commit(work, files);

  const bare = join(root, "served", `${name}.git`);
  await run("git", ["clone", "--quiet", "--bare", work, bare]);

  return `https://localhost:${String(git.port)}/${name}.git`;
}

async function change(
  url: string,
  files: Readonly<Record<string, string | null>>,
): Promise<void> {
  const name =
    url
      .split("/")
      .pop()
      ?.replace(/\.git$/, "") ?? "";

  const work = join(root, "work", name);

  await commit(work, files);

  await run("git", [
    "-C",
    work,
    "push",
    "--quiet",
    join(root, "served", `${name}.git`),
    "main",
  ]);
}

async function commit(
  work: string,
  files: Readonly<Record<string, string | null>>,
): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) {
      await rm(join(work, path), { recursive: true });
    } else {
      await mkdir(join(work, path, ".."), { recursive: true });
      await writeFile(join(work, path), content);
    }
  }

  await run("git", ["-C", work, "add", "--all"]);

  await run("git", [
    "-C",
    work,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "-m",
    "change",
  ]);
}

// Git's own smart HTTP server, run as a CGI program for each request.
