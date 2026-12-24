import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Assignment,
  type Environment,
  type Profile,
  type ProfileFiles,
  protocolVersion,
  type Session,
  versionHeader,
} from "@pipoca/protocol";
import { runAgent } from "@pipoca/runner";
import { until } from "@pipoca/testing/until";
import { binary } from "./binary";
import { json, testServer, type TestServer } from "./testdata/harness";
import { runnerCredentials } from "./testdata/runners";

let root: string;
let server: TestServer;
let runners: ReturnType<typeof runnerCredentials>;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "profile-models-")));

  server = testServer({
    database: join(root, "server.db"),
    configDir: join(root, "config"),
    runners: { pollWaitMs: 0 },
  });

  runners = runnerCredentials(server, server.signedIn);
});

afterEach(async () => {
  await server.close();
  await rm(root, { recursive: true, force: true });
});

const proxy = {
  baseUrl: "http://localhost:1/v1",
  api: "openai-completions",
  models: [{ id: "small" }],
};

const modelsJson = (provider: object, id = "proxy"): string =>
  JSON.stringify({ providers: { [id]: { ...proxy, ...provider } } });

async function put(folder: string, text: string): Promise<Response> {
  return fetch(new URL(`${folder}/files/models.json`, server.url), {
    method: "PUT",
    headers: { cookie: await server.signedIn() },
    body: text,
  });
}

async function saved(folder: string): Promise<{
  readonly providers: Readonly<Record<string, Record<string, unknown>>>;
}> {
  return json(server.api(`${folder}/files/models.json`));
}

async function profile(name: string, buildsOn?: string): Promise<string> {
  const { id } = await json<Profile>(
    server.api("/api/profiles", { body: { name, buildsOn } }),
  );

  return `/api/profiles/${id}`;
}

async function poll(): Promise<{ readonly start: readonly Assignment[] }> {
  return json(
    fetch(new URL("/runner/work", server.url), {
      method: "POST",
      headers: {
        [versionHeader]: String(protocolVersion),
        authorization: `Bearer ${await runners.token("vm")}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ running: [], folders: [], models: [] }),
    }),
  );
}

// What a machine gets to start a Session on the Profile.
async function started(folder: string): Promise<Assignment | undefined> {
  await poll();

  const environment = (
    await json<Environment[]>(server.api("/api/environments"))
  ).find(({ provider }) => provider === "vm");

  await json(
    server.api("/api/sessions", {
      body: {
        environment: environment?.id,
        profile: folder.split("/").at(-1),
        workspace: { kind: "folder", path: root },
      },
    }),
  );

  return (await poll()).start[0];
}

async function everythingIn(folder: string): Promise<string> {
  const paths = await readdir(folder, { recursive: true });

  const texts = await Promise.all(
    paths.map(async (path) =>
      (await stat(join(folder, path))).isFile()
        ? readFile(join(folder, path), "utf8")
        : "",
    ),
  );

  return texts.join("\n");
}

test("keeps a key written in models.json sealed, and gives it only to a Session's start", async () => {
  const folder = await profile("Work");

  const text = modelsJson({
    apiKey: "sk-secret",
    headers: { "X-Api-Key": "hdr-secret", "X-Title": "Pipoca" },
  });

  expect((await put(folder, `// Our proxy\n${text}`)).status).toBe(204);

  expect((await saved(folder)).providers["proxy"]).toMatchObject({
    apiKey: "$MODEL_KEY_PROXY",
    headers: { "X-Api-Key": "$MODEL_KEY_PROXY_X_API_KEY", "X-Title": "Pipoca" },
  });

  expect(
    (await json<{ path: string }[]>(server.api(`${folder}/files`))).map(
      ({ path }) => path,
    ),
  ).toEqual(["models.json"]);

  expect(await everythingIn(join(root, "config"))).not.toContain("secret");

  expect((await started(folder))?.modelKeys).toEqual({
    MODEL_KEY_PROXY: "sk-secret",
    MODEL_KEY_PROXY_X_API_KEY: "hdr-secret",
  });
});

test("saving models.json again keeps its keys, replaces one that is written anew and forgets those it dropped", async () => {
  const folder = await profile("Work");

  const variables = async (): Promise<unknown> =>
    (await started(folder))?.modelKeys;

  await put(folder, modelsJson({ apiKey: "one" }));
  const { providers } = await saved(folder);

  await put(
    folder,
    JSON.stringify({
      providers: { ...providers, other: { ...proxy, apiKey: "two" } },
    }),
  );

  expect(await variables()).toEqual({
    MODEL_KEY_PROXY: "one",
    MODEL_KEY_OTHER: "two",
  });

  await put(folder, modelsJson({ apiKey: "three" }));
  expect(await variables()).toEqual({ MODEL_KEY_PROXY: "three" });

  await server.api(`${folder}/files/models.json`, { method: "DELETE" });
  expect(await variables()).toEqual({});
});

test("leaves keys that name a variable or run a command as they are", async () => {
  const folder = await profile("Work");

  const text = modelsJson({
    apiKey: "$PROXY_KEY",
    headers: { Token: "!pass" },
  });

  await put(folder, text);

  expect(JSON.stringify(await saved(folder))).toBe(text);
  expect((await started(folder))?.modelKeys).toEqual({});
});

test("refuses a models.json it can't read, since it may hold a key", async () => {
  const folder = await profile("Work");
  const response = await put(folder, '{ "providers": { "a": "sk-secret"');

  expect(response.status).toBe(400);
  expect(await response.text()).toContain("models.json isn't valid JSON");
});

test("adds up models.json and its keys across layers", async () => {
  const under = await profile("Under");
  const over = await profile("Over", "under");

  await put(
    "/api/settings/base-profile",
    `{ // For everyone\n"providers": ${JSON.stringify({ base: { ...proxy, apiKey: "base" }, proxy: { ...proxy, apiKey: "base" } })} }`,
  );

  await put("/api/me/profile-defaults", modelsJson({ apiKey: "mine" }, "mine"));
  await put(under, modelsJson({ apiKey: "under" }, "under"));
  await put(over, modelsJson({ apiKey: "over", baseUrl: "http://over/v1" }));

  const start = await started(over);

  expect(start?.modelKeys).toEqual({
    MODEL_KEY_BASE: "base",
    MODEL_KEY_MINE: "mine",
    MODEL_KEY_UNDER: "under",
    MODEL_KEY_PROXY: "over",
  });

  const sent = await json<Record<string, string>>(
    server.api(`${over}/stacked`),
  );

  expect(JSON.parse(sent["models.json"] ?? "{}")).toMatchObject({
    providers: {
      base: { apiKey: "$MODEL_KEY_BASE" },
      mine: { apiKey: "$MODEL_KEY_MINE" },
      under: { apiKey: "$MODEL_KEY_UNDER" },
      proxy: { apiKey: "$MODEL_KEY_PROXY", baseUrl: "http://over/v1" },
    },
  });
});

test("offers the models a models.json lists before any machine has them", async () => {
  await poll();
  await put("/api/me/profile-defaults", modelsJson({ apiKey: "a" }));

  const [environment] = await json<Environment[]>(
    server.api("/api/environments"),
  );

  expect(environment?.models).toEqual([{ provider: "proxy", id: "small" }]);
});

test("a solo install's Pi setup shows no keys of its models.json, and importing it brings them", async () => {
  const pi = join(root, "agent");
  await mkdir(pi);
  await writeFile(join(pi, "AGENTS.md"), "Be brief.");

  await writeFile(
    join(pi, "models.json"),
    modelsJson({
      apiKey: "sk-proxy",
      headers: { Authorization: "Bearer team", "X-Title": "Pipoca" },
    }),
  );

  await server.close();
  const socket = join(root, "run", "pipoca.sock");

  const solo = (cookie?: string): TestServer =>
    testServer({
      database: join(root, "server.db"),
      configDir: join(root, "config"),
      runners: { pollWaitMs: 0 },
      builtIns: false,
      solo: { name: "pedro", socket, piFolder: pi },
      ...(cookie !== undefined && { cookie }),
    });

  server = solo();

  const { url } = await json<{ url: string }>(
    fetch("http://localhost/link", { method: "POST", unix: socket }),
  );

  const visit = await fetch(url, { redirect: "manual" });
  await server.close();
  server = solo(visit.headers.get("set-cookie")?.split(";")[0] ?? "");
  runners = runnerCredentials(server, server.signedIn);

  const found = async (): Promise<ProfileFiles["files"]> =>
    (await json<ProfileFiles>(server.api("/api/me/pi-setup"))).files;

  const files = await found();
  const shown = atob(files["models.json"] ?? "");

  expect(shown).toContain("Pipoca");
  expect(shown).not.toMatch(/sk-proxy|Bearer team/);

  const defaults = "/api/me/profile-defaults";

  await server.api(`${defaults}/files`, { body: { files } });

  expect((await saved(defaults)).providers["proxy"]).toMatchObject({
    apiKey: "$MODEL_KEY_PROXY",
    headers: {
      Authorization: "$MODEL_KEY_PROXY_AUTHORIZATION",
      "X-Title": "Pipoca",
    },
  });

  expect((await started(await profile("Work")))?.modelKeys).toEqual({
    MODEL_KEY_PROXY: "sk-proxy",
    MODEL_KEY_PROXY_AUTHORIZATION: "Bearer team",
  });

  await writeFile(join(pi, "models.json"), "{ sk-broken");

  expect(Object.keys(await found())).toEqual(["AGENTS.md"]);
});

test("a copy of a Profile keeps its keys", async () => {
  const folder = await profile("Work");
  await put(folder, modelsJson({ apiKey: "one" }));

  const copy = await json<Profile>(
    server.api("/api/profiles", { body: { from: "work" } }),
  );

  expect((await started(`/api/profiles/${copy.id}`))?.modelKeys).toEqual({
    MODEL_KEY_PROXY: "one",
  });
});

test("a copy of a Profile keeps a key written into its folder by hand", async () => {
  const folder = await profile("Work");
  await put(folder, modelsJson({ apiKey: "one" }));

  await writeFile(
    join(root, "config", "profiles", "work", "models.json"),
    modelsJson({ apiKey: "two" }),
  );

  const copy = await json<Profile>(
    server.api("/api/profiles", { body: { from: "work" } }),
  );

  expect((await started(`/api/profiles/${copy.id}`))?.modelKeys).toEqual({
    MODEL_KEY_PROXY: "two",
  });
});

test("a Session answers with a model of its Profile's models.json, next to the machine's own", async () => {
  const asked: (string | null)[] = [];

  const endpoint = Bun.serve({
    port: 0,
    fetch: (request) => {
      asked.push(request.headers.get("authorization"));

      const chunk = (delta: object, finish: string | null): string =>
        `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 0, model: "small", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

      return new Response(
        `${chunk({ role: "assistant", content: "Hello from the proxy" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });

  const controller = new AbortController();
  const machine = join(root, "laptop");

  const agent = runAgent({
    binary,
    server: server.url.href,
    provider: "laptop",
    credential: { key: await runners.key("laptop") },
    dataDir: machine,
    extensionPaths: [],
    folders: [root],
    log: () => undefined,
    signal: controller.signal,
  });

  try {
    await until(async () =>
      stat(join(machine, "logins")).then(
        () => true,
        () => false,
      ),
    );

    await writeFile(
      join(machine, "logins", "models.json"),
      modelsJson({ apiKey: "here" }, "machine"),
    );

    const folder = await profile("Work");
    const baseUrl = new URL("/v1", endpoint.url).href;

    await put(folder, modelsJson({ apiKey: "sk-secret", baseUrl }));

    const environment = async (): Promise<Environment | undefined> =>
      (await json<Environment[]>(server.api("/api/environments"))).find(
        ({ online }) => online,
      );

    await until(async () => (await environment()) !== undefined);

    const session = await json<Session>(
      server.api("/api/sessions", {
        body: {
          environment: (await environment())?.id,
          profile: "work",
          model: { provider: "proxy", id: "small" },
          firstMessage: "hi",
          workspace: { kind: "folder", path: root },
        },
      }),
    );

    await until(() => asked.length > 0);
    expect(asked[0]).toBe("Bearer sk-secret");

    await until(async () => {
      const models = (await environment())?.models ?? [];

      return models.some(({ provider }) => provider === "machine");
    });

    expect(
      await readFile(join(machine, "profiles", "work", "models.json"), "utf8"),
    ).toContain("$MODEL_KEY_PROXY");

    const merged = join(machine, "profiles", "work", ".pipoca-models.json");

    expect(await readFile(merged, "utf8")).toContain("here");
    expect((await stat(merged)).mode & 0o777).toBe(0o600);

    await json(
      server.api(`/api/sessions/${session.id}`, {
        method: "PATCH",
        body: { archived: true },
      }),
    );
  } finally {
    controller.abort();
    await agent;
    await endpoint.stop(true);
  }
}, 30_000);
