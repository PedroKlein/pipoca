import { afterEach, beforeEach, expect, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type Assignment,
  type Attempt,
  type Environment,
  type ForkedSession,
  type Joined,
  type Session,
  type WorkspaceRequest,
  protocolVersion,
  versionHeader,
  type Work,
  type WorkPoll,
} from "@pipoca/protocol";
import { definePlugin, defineServer } from "@pipoca/plugins";
import type { Runners } from "@pipoca/plugins";
import { readSse } from "@pipoca/protocol";
import { runnerCredentials } from "./testdata/runners";
import { json, testServer, type TestServer } from "./testdata/harness";

const leaseMs = 200;

let server: TestServer;
let runners: ReturnType<typeof runnerCredentials>;

let machines: Runners | undefined;
let startsRunners = false;

const machinesPart = defineServer(
  definePlugin({ id: "machines", title: "Machines", description: "" }),
  ({ provide }) => {
    machines = provide.runners({
      kind: { label: "Machines", icon: "cloud" },
      starts: () => startsRunners,
    });
  },
);

function startServer({
  pollWaitMs = 0,
  offlineAfterMs = 30_000,
}: {
  readonly pollWaitMs?: number;
  readonly offlineAfterMs?: number;
} = {}): void {
  server = testServer({
    runners: { pollWaitMs, offlineAfterMs, leaseMs },
    builtIns: false,
    servers: [machinesPart],
  });

  runners = runnerCredentials(server, server.signedIn);
}

beforeEach(() => {
  startServer();
});

afterEach(async () => {
  startsRunners = false;
  await server.close();
});

async function poll(
  runner: string,
  {
    folders = [],
    models = [],
    running = [],
    capacity,
    session,
    reach,
    environment = "laptops",
  }: {
    readonly environment?: string;
    readonly session?: string;
    readonly reach?: WorkPoll["reach"];
    readonly folders?: readonly string[];
    readonly models?: WorkPoll["models"];
    readonly running?: readonly Attempt[];
    readonly capacity?: number;
  } = {},
): Promise<{
  readonly start: readonly Assignment[];
  readonly unload: readonly Attempt[];
  readonly alone?: boolean;
}> {
  const body: WorkPoll = {
    running,
    folders,
    models,
    ...(capacity !== undefined && { capacity }),
    ...(session !== undefined && { session }),
    ...(reach !== undefined && { reach }),
  };

  return json(
    fetch(new URL("/runner/work", server.url), {
      method: "POST",
      headers: {
        [versionHeader]: String(protocolVersion),
        authorization: `Bearer ${await runners.token(runner, environment)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }),
  );
}

async function claimed(
  runner: string,
  options?: Parameters<typeof poll>[1],
): Promise<readonly Assignment[]> {
  return (await poll(runner, options)).start;
}

async function startSession(
  workspace: string | WorkspaceRequest,
): Promise<string> {
  const session = await json<{ readonly id: string }>(
    server.api("/api/sessions", {
      body: {
        workspace:
          typeof workspace === "string"
            ? { kind: "folder", path: workspace }
            : workspace,
      },
    }),
  );

  return session.id;
}

async function environmentId(provider = "laptops"): Promise<string> {
  const listed = await json<Environment[]>(server.api("/api/environments"));

  return listed.find((each) => each.provider === provider)?.id ?? "";
}

async function unplaced(): Promise<readonly string[]> {
  const id = await environmentId();

  return machines?.unplaced(id).map((session) => session.id) ?? [];
}

function ids(assignments: readonly Assignment[]): readonly string[] {
  return assignments.map(({ sessionId }) => sessionId);
}

test("lists every runner that joined an Environment's pool", async () => {
  await claimed("mac-1", { folders: ["/srv/a"], capacity: 2 });
  await claimed("mac-2", { folders: ["/srv/b"] });

  const environments = await json<Environment[]>(
    server.api("/api/environments"),
  );

  expect(environments).toMatchObject([
    {
      provider: "laptops",
      online: true,
      folders: ["/srv/a", "/srv/b"],
      runners: [
        { name: "mac-1", online: true, capacity: 2, running: 0 },
        { name: "mac-2", online: true, capacity: null, running: 0 },
      ],
    },
  ]);
});

test("offers only the models logged in on online runners", async () => {
  await server.close();
  startServer({ offlineAfterMs: 100 });

  const gone = { provider: "anthropic", id: "claude-gone" };
  const here = { provider: "openai", id: "gpt-here" };

  await claimed("mac-1", { models: [gone] });
  await server.clock.advance(150);
  await claimed("mac-2", { models: [here] });

  const [environment] = await json<Environment[]>(
    server.api("/api/environments"),
  );

  expect(environment?.models).toEqual([here]);
});

test("places a folder Session on the runner that lists the folder", async () => {
  await claimed("mac-1", { folders: ["/srv/a"] });
  await claimed("mac-2", { folders: ["/srv/b"] });

  const id = await startSession("/srv/b/app");

  const onFirst = await claimed("mac-1", { folders: ["/srv/a"] });
  const onSecond = await claimed("mac-2", { folders: ["/srv/b"] });

  expect(onFirst).toEqual([]);
  expect(ids(onSecond)).toEqual([id]);
});

test("gives a runner no more Sessions than its capacity has room for", async () => {
  await claimed("mac-1", { capacity: 1 });

  const first = await startSession("/srv/a");
  const second = await startSession("/srv/b");

  const [assigned] = await claimed("mac-1", { capacity: 1 });
  if (!assigned) {
    throw new Error("no session was assigned");
  }

  const whileFull = await claimed("mac-1", {
    capacity: 1,
    running: [
      { sessionId: assigned.sessionId, generation: assigned.generation },
    ],
  });

  expect(assigned.sessionId).toBe(first);
  expect(whileFull).toEqual([]);
  expect(ids(await claimed("mac-2"))).toEqual([second]);
});

async function report(
  { sessionId, generation }: Assignment,
  status: "idle" | "running",
): Promise<void> {
  await fetch(new URL(`/runner/sessions/${sessionId}/events`, server.url), {
    method: "POST",
    headers: {
      [versionHeader]: String(protocolVersion),
      authorization: `Bearer ${await runners.token("mac-1", "laptops")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      generation,
      events: [{ type: "status", status }],
    }),
  });
}

async function shown(id: string): Promise<Session> {
  return json(server.api(`/api/sessions/${id}`));
}

test("puts the Session idle longest to sleep when one waits for a place, and never a busy one", async () => {
  await claimed("mac-1", { capacity: 2 });
  await startSession("/srv/a");
  await startSession("/srv/b");
  const running = await claimed("mac-1", { capacity: 2 });
  const [older, newer] = running;

  if (older === undefined || newer === undefined) {
    throw new Error("the Sessions weren't assigned");
  }

  await report(older, "running");
  await report(newer, "running");
  const waiting = await startSession("/srv/c");
  const busy = await poll("mac-1", { capacity: 2, running });

  expect(busy).toMatchObject({ start: [], unload: [] });

  expect((await shown(waiting)).waitsFor).toBe(
    "a free place, as many Sessions as its runner takes are open",
  );

  await report(older, "idle");
  await server.clock.advance(1000);
  await report(newer, "idle");

  const full = await poll("mac-1", { capacity: 2, running });
  const unloading = await poll("mac-1", { capacity: 2, running });

  const freed = await poll("mac-1", { capacity: 2, running: [newer] });

  expect(full.unload.map(({ sessionId }) => sessionId)).toEqual([
    older.sessionId,
  ]);

  expect(unloading.unload).toEqual(full.unload);
  expect((await shown(older.sessionId)).status).toBe("sleeping");
  expect((await shown(newer.sessionId)).status).toBe("idle");
  expect(ids(freed.start)).toEqual([waiting]);
});

test("lists the Session used last first, by when its turns start and end", async () => {
  const listed = async (): Promise<readonly string[]> =>
    ((await (await server.api("/api/sessions")).json()) as Session[]).map(
      ({ id }) => id,
    );

  await claimed("mac-1", { capacity: 2 });
  await startSession("/srv/a");
  await server.clock.advance(1000);
  await startSession("/srv/b");
  const [first, second] = await claimed("mac-1", { capacity: 2 });

  if (first === undefined || second === undefined) {
    throw new Error("the Sessions weren't assigned");
  }

  expect(await listed()).toEqual([second.sessionId, first.sessionId]);

  await server.clock.advance(1000);
  await report(first, "running");
  expect(await listed()).toEqual([first.sessionId, second.sessionId]);

  await report(second, "running");
  await server.clock.advance(1000);
  await report(second, "idle");
  expect(await listed()).toEqual([second.sessionId, first.sessionId]);
});

test("leaves idle Sessions be where a plugin starts another runner for one that waits", async () => {
  startsRunners = true;
  await claimed("mac-1", { capacity: 1 });
  await startSession("/srv/a");
  const running = await claimed("mac-1", { capacity: 1 });
  const [open] = running;

  if (open === undefined) {
    throw new Error("the Session wasn't assigned");
  }

  await report(open, "idle");
  await startSession("/srv/b");

  expect(await poll("mac-1", { capacity: 1, running })).toMatchObject({
    start: [],
    unload: [],
  });
});

test("fails a Session whose process keeps dying soon after it starts", async () => {
  await claimed("mac", { folders: ["/srv/a"] });
  const id = await startSession("/srv/a");

  for (let start = 1; start <= 3; start += 1) {
    expect(ids(await claimed("mac", { folders: ["/srv/a"] }))).toEqual([id]);
  }

  expect(await claimed("mac", { folders: ["/srv/a"] })).toEqual([]);

  const session = await json<Session>(server.api(`/api/sessions/${id}`));

  expect(session.status).toBe("failed");
  expect(session.error).toContain("3 times in a row");

  await server.api(`/api/sessions/${id}/restart`, { body: {} });

  for (let start = 1; start <= 3; start += 1) {
    expect(ids(await claimed("mac", { folders: ["/srv/a"] }))).toEqual([id]);
  }
});

test("sends an interrupted Session back to the runner it ran on", async () => {
  await claimed("mac-1");

  const id = await startSession("/srv/a");

  expect(ids(await claimed("mac-1"))).toEqual([id]);

  // mac-1 no longer reports the attempt and has no room to take it again.
  await claimed("mac-1", {
    capacity: 1,
    running: [{ sessionId: "other", generation: 1 }],
  });

  expect(await claimed("mac-2")).toEqual([]);
  expect(ids(await claimed("mac-1"))).toEqual([id]);
});

test("tells a runner it is alone once no other runner could take its Sessions", async () => {
  await server.clock.advance(leaseMs);

  const alone = await poll("mac-1");

  await poll("mac-2");

  const joined = await poll("mac-1");

  startsRunners = true;

  const elsewhere = await poll("mac-3", { environment: "pods" });

  expect(alone.alone).toBe(true);
  expect(joined.alone).toBe(false);
  expect(elsewhere.alone).toBe(false);
});

test("moves a Session whose Workspace can be cloned again once its runner's lease lapses", async () => {
  await claimed("mac-1");

  const clone = await startSession({
    kind: "clone",
    repository: "https://example.com/app.git",
  });

  const folder = await startSession("/srv/a");
  const first = await claimed("mac-1");

  await server.clock.advance(leaseMs * 1.5);

  const moved = await claimed("mac-2");
  const back = await poll("mac-1", { running: [...first] });

  const session = await json<Session>(server.api(`/api/sessions/${clone}`));

  expect(ids(first)).toEqual([clone, folder]);
  expect(moved).toMatchObject([{ sessionId: clone, generation: 2 }]);
  expect(session).toMatchObject({ runner: "mac-2", status: "starting" });
  expect(back.unload).toEqual([{ sessionId: clone, generation: 1 }]);
  expect(back.start).toEqual([]);
});

test("tells a runner to start fresh when a Session comes back from another runner, and not on a restart", async () => {
  await claimed("mac-1");

  const clone = await startSession({
    kind: "clone",
    repository: "https://example.com/app.git",
  });

  const first = await claimed("mac-1");

  // mac-1 lost the attempt and takes it again.
  await claimed("mac-1", {
    capacity: 1,
    running: [{ sessionId: "other", generation: 1 }],
  });

  const restarted = await claimed("mac-1");

  await server.clock.advance(leaseMs * 1.5);
  const moved = await claimed("mac-2");

  await server.clock.advance(leaseMs * 1.5);
  const back = await claimed("mac-1");

  expect(first).toMatchObject([{ sessionId: clone, generation: 1 }]);
  expect(first[0]?.fresh).toBeUndefined();
  expect(restarted).toMatchObject([{ sessionId: clone, generation: 2 }]);
  expect(restarted[0]?.fresh).toBeUndefined();

  expect(moved).toMatchObject([
    { sessionId: clone, generation: 3, fresh: true },
  ]);

  expect(back).toMatchObject([
    { sessionId: clone, generation: 4, fresh: true },
  ]);
});

test("keeps a Session on its runner while a runner with the same name polls for another Environment", async () => {
  await claimed("mac-1");

  const clone = await startSession({
    kind: "clone",
    repository: "https://example.com/app.git",
  });

  const first = await claimed("mac-1");

  await poll("mac-1", { running: [...first] });
  await poll("mac-1", { environment: "elsewhere" });

  const elsewhere = await claimed("mac-2");

  const session = await json<Session>(server.api(`/api/sessions/${clone}`));

  expect(ids(first)).toEqual([clone]);
  expect(elsewhere).toEqual([]);

  expect(session).toMatchObject({
    runner: "mac-1",
    status: "starting",
    generation: 1,
    online: true,
  });
});

test("gives a runner an Environment's secrets without logging them", async () => {
  await claimed("mac-1");

  const [environment] = await json<Environment[]>(
    server.api("/api/environments"),
  );

  await server.api(`/api/environments/${environment?.id ?? ""}`, {
    method: "PATCH",
    body: { secrets: { TOKEN: "s3cret" } },
  });

  await startSession("/srv/a");
  const [assignment] = await claimed("mac-1");

  expect(assignment?.environment.variables).toEqual({ TOKEN: "s3cret" });

  expect(server.logs.some((line) => line.includes("session assigned"))).toBe(
    true,
  );

  expect(server.logs.join("\n")).not.toContain("s3cret");
});

test("forks a Session that never started from where it would have, and keeps folder Sessions in their Environment", async () => {
  await claimed("mac-1");
  await claimed("vm-1", { environment: "elsewhere" });

  const environments = await json<Environment[]>(
    server.api("/api/environments"),
  );

  const elsewhere = environments.find(
    ({ provider }) => provider === "elsewhere",
  );

  const fork = async (id: string): Promise<Response> =>
    server.api("/api/sessions", {
      body: { from: { session: id }, environment: elsewhere?.id },
    });

  const folder = await startSession("/srv/a");

  const clone = await startSession({
    kind: "clone",
    repository: "https://example.com/app.git",
    startPoint: "main",
  });

  const folderFork = await fork(folder);
  const cloneFork = await fork(clone);
  const forked = await json<Session>(Promise.resolve(cloneFork));

  expect(folderFork.status).toBe(409);
  expect(cloneFork.status).toBe(201);

  expect(forked).toMatchObject({
    environmentId: elsewhere?.id,
    workspace: {
      kind: "clone",
      repository: "https://example.com/app.git",
      startPoint: "main",
    },
  });
});

async function forkFrom(
  id: string,
  { entry }: { readonly entry?: string },
): Promise<Response> {
  return server.api("/api/sessions", {
    body: { from: { session: id, ...(entry !== undefined && { entry }) } },
  });
}

test("forks from a user message with only the entries before it on its branch", async () => {
  const runner = await runners.token("mac-1", "laptops");
  const id = await startSession("/srv/a");

  const work = await json<Work>(
    asRunner(runner, "/runner/work", { ...emptyPoll, folders: ["/srv/a"] }),
  );

  const message = (
    entryId: string,
    parentId: string | null,
    role: "user" | "assistant",
    text: string,
  ): string =>
    JSON.stringify({
      type: "message",
      id: entryId,
      parentId,
      timestamp: "2026-10-29T10:00:00.000Z",
      message: { role, content: text, timestamp: 0 },
    });

  const header = JSON.stringify({ type: "session", version: 3, id: "pi-1" });

  // u3 starts a second branch from a1, after the branch through u2.
  const lines = [
    header,
    message("u1", null, "user", "first"),
    message("a1", "u1", "assistant", "one"),
    message("u2", "a1", "user", "second"),
    message("a2", "u2", "assistant", "two"),
    message("u3", "a1", "user", "other"),
    message("a3", "u3", "assistant", "three"),
  ];

  await asRunner(work.start[0]?.token, `/runner/sessions/${id}/transcript`, {
    generation: work.start[0]?.generation,
    start: 0,
    lines,
  });

  const fromMessage = await forkFrom(id, { entry: "u2" });
  const forked = await json<ForkedSession>(Promise.resolve(fromMessage));
  const whole = await json<ForkedSession>(forkFrom(id, {}));
  const assistant = await forkFrom(id, { entry: "a1" });
  const unknown = await forkFrom(id, { entry: "nope" });

  const claims = await json<Work>(
    asRunner(runner, "/runner/work", {
      ...emptyPoll,
      folders: ["/srv/a"],
      running: work.start.map(({ sessionId, generation }) => ({
        sessionId,
        generation,
      })),
    }),
  );

  const transcript = async (session: string): Promise<readonly string[]> =>
    (
      await json<{ entries: string[] }>(
        asRunner(
          claims.start.find(({ sessionId }) => sessionId === session)?.token,
          `/runner/sessions/${session}/transcript`,
        ),
      )
    ).entries;

  expect(fromMessage.status).toBe(201);
  expect(forked.editorText).toBe("second");
  expect(whole.editorText).toBeUndefined();
  expect(await transcript(forked.id)).toEqual(lines.slice(0, 3));
  expect(await transcript(whole.id)).toEqual(lines);
  expect(assistant.status).toBe(400);

  expect(await assistant.json()).toEqual({
    error: "unknown_entry",
    message: "That isn't one of the Session's messages.",
  });

  expect(unknown.status).toBe(400);
});

test("forks a started clone from its branch, or from its restore point once archived", async () => {
  const runner = await runners.token("mac-1", "laptops");

  const id = await startSession({
    kind: "clone",
    repository: "https://example.com/app.git",
  });

  const work = await json<Work>(asRunner(runner, "/runner/work", emptyPoll));
  const live = await json<Session>(forkFrom(id, {}));

  await server.api(`/api/sessions/${id}`, {
    method: "PATCH",
    body: { archived: true },
  });

  const removing = await json<Work>(
    asRunner(runner, "/runner/work", emptyPoll),
  );

  const removal = removing.remove.find(({ sessionId }) => sessionId === id);

  await asRunner(
    work.start[0]?.token,
    `/runner/sessions/${id}/workspace-removal`,
    {
      generation: removal?.generation,
      outcome: "removed",
      restore: { ...removal?.workspace, restorePoint: "origin/pipoca/pushed" },
    },
  );

  const archived = await json<Session>(forkFrom(id, {}));

  expect(work.start.map(({ sessionId }) => sessionId)).toEqual([id]);

  expect(live.workspace).toMatchObject({
    kind: "clone",
    startPoint: `pipoca/${id.slice(-8)}`,
    forked: true,
  });

  expect(archived.workspace).toMatchObject({
    kind: "clone",
    startPoint: "origin/pipoca/pushed",
  });

  expect(archived.workspace).not.toHaveProperty("forked");
});

async function asRunner(
  token: string | undefined,
  path: string,
  body?: unknown,
): Promise<Response> {
  return fetch(new URL(path, server.url), {
    method: body === undefined ? "GET" : "POST",
    headers: {
      [versionHeader]: String(protocolVersion),
      "content-type": "application/json",
      ...(token !== undefined && { authorization: `Bearer ${token}` }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

const emptyPoll: WorkPoll = { running: [], folders: [], models: [] };

test("lets a runner join only with its Environment's key", async () => {
  await runners.key("laptops");

  const wrongKey = await fetch(new URL("/runner/join", server.url), {
    method: "POST",
    headers: {
      [versionHeader]: String(protocolVersion),
      "content-type": "application/json",
      authorization: "Bearer pck_guess",
    },
    body: JSON.stringify({ name: "mac-1" }),
  });

  expect(wrongKey.status).toBe(401);

  expect((await asRunner(undefined, "/runner/work", emptyPoll)).status).toBe(
    401,
  );

  expect((await asRunner("pct_guess", "/runner/work", emptyPoll)).status).toBe(
    401,
  );

  const token = await runners.token("mac-1", "laptops");

  expect((await asRunner(token, "/runner/work", emptyPoll)).status).toBe(200);
});

test("lets go of runners that joined with an Environment's earlier key", async () => {
  const token = await runners.token("mac-1", "laptops");
  const id = await startSession("/srv/a");

  const work = await json<Work>(
    asRunner(token, "/runner/work", { ...emptyPoll, folders: ["/srv/a"] }),
  );

  const sessionToken = work.start[0]?.token;

  const [environment] = await json<Environment[]>(
    server.api("/api/environments"),
  );

  const replaced = await server.api(
    `/api/environments/${environment?.id ?? ""}/keys`,
    { method: "POST" },
  );

  expect(replaced.status).toBe(201);
  expect((await asRunner(token, "/runner/work", emptyPoll)).status).toBe(401);

  expect(
    (await asRunner(sessionToken, `/runner/sessions/${id}/transcript`)).status,
  ).toBe(401);
});

test("an archived Session's token works while it unloads, and not after", async () => {
  const token = await runners.token("mac-1", "laptops");
  const id = await startSession("/srv/a");

  const work = await json<Work>(
    asRunner(token, "/runner/work", { ...emptyPoll, folders: ["/srv/a"] }),
  );

  const status = async (holder: string | undefined): Promise<number> =>
    (await asRunner(holder, `/runner/sessions/${id}/transcript`)).status;

  await server.api(`/api/sessions/${id}`, {
    method: "PATCH",
    body: { archived: true },
  });

  expect(await status(work.start[0]?.token)).toBe(200);

  await server.clock.advance(11 * 60_000);

  expect(await status(work.start[0]?.token)).toBe(404);
  expect(await status(token)).toBe(200);
});

test("keeps a Session's token while its runner polls, and drops it with the runner's", async () => {
  const day = 24 * 60 * 60_000;

  const token = await runners.token("mac-1", "laptops");
  const id = await startSession("/srv/a");

  const work = await json<Work>(
    asRunner(token, "/runner/work", { ...emptyPoll, folders: ["/srv/a"] }),
  );

  const [assignment] = work.start;
  const running = { ...emptyPoll, running: [...work.start] };

  const transcript = async (): Promise<number> =>
    (await asRunner(assignment?.token, `/runner/sessions/${id}/transcript`))
      .status;

  await server.clock.advance(29 * day);
  expect((await asRunner(token, "/runner/work", running)).status).toBe(200);

  await server.clock.advance(29 * day);
  expect(await transcript()).toBe(200);

  await server.clock.advance(31 * day);
  expect((await asRunner(token, "/runner/work", running)).status).toBe(401);
  expect(await transcript()).toBe(401);
});

test("gives each Session a token that reaches only that Session", async () => {
  const runner = await runners.token("mac-1", "laptops");
  const first = await startSession("/srv/a");
  const second = await startSession("/srv/a");

  const work = await json<Work>(
    asRunner(runner, "/runner/work", { ...emptyPoll, folders: ["/srv/a"] }),
  );

  const token = work.start.find(({ sessionId }) => sessionId === first)?.token;

  const statuses = [
    (await asRunner(token, `/runner/sessions/${first}/transcript`)).status,
    (await asRunner(token, `/runner/sessions/${second}/transcript`)).status,
    (await asRunner(token, "/runner/work", emptyPoll)).status,
  ];

  expect(work.start.map(({ sessionId }) => sessionId).sort()).toEqual(
    [first, second].sort(),
  );

  expect(work.start).toHaveLength(2);

  expect(statuses).toEqual([200, 404, 404]);
});

test("makes an Environment once, with a key, under a name runners can use", async () => {
  const create = async (name: string): Promise<Response> =>
    server.api("/api/environments", { body: { name } });

  const created = await create("builders");

  const body = (await created.json()) as Environment & { key: string };

  expect(created.status).toBe(201);
  expect(body).toMatchObject({ name: "builders", hasKey: true });
  expect(body.key).toStartWith("pck_");
  expect((await create("builders")).status).toBe(409);
  expect((await create("no spaces")).status).toBe(422);
});

test("makes an Environment named after the first runner that joins with a join key", async () => {
  const joinKey = async (): Promise<string> => {
    const made = await server.api("/api/join-keys", { method: "POST" });

    expect(made.status).toBe(201);

    return ((await made.json()) as { key: string }).key;
  };

  const join = async (key: string, name: string): Promise<Joined> =>
    json<Joined>(
      fetch(new URL("/runner/join", server.url), {
        method: "POST",
        headers: {
          [versionHeader]: String(protocolVersion),
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({ name }),
      }),
    );

  await runners.key("laptops");
  const key = await joinKey();

  expect(key).toStartWith("pck_");
  expect((await join(key, "mac-studio")).environment).toBe("mac-studio");
  expect((await join(key, "mac-studio")).environment).toBe("mac-studio");

  expect((await join(await joinKey(), "laptops")).environment).toBe(
    "laptops-2",
  );

  const listed = await json<Environment[]>(server.api("/api/environments"));

  expect(
    listed
      .map(({ name, hasKey }) => ({ name, hasKey }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  ).toEqual([
    { name: "laptops", hasKey: true },
    { name: "laptops-2", hasKey: true },
    { name: "mac-studio", hasKey: true },
  ]);
});

async function joinAs(
  name: string,
  environment = "laptops",
): Promise<Response> {
  return fetch(new URL("/runner/join", server.url), {
    method: "POST",
    headers: {
      [versionHeader]: String(protocolVersion),
      "content-type": "application/json",
      authorization: `Bearer ${await runners.key(environment)}`,
    },
    body: JSON.stringify({ name }),
  });
}

test("refuses a runner that joins under the name of one online there", async () => {
  const token = await runners.token("mac-1", "laptops");

  expect((await asRunner(token, "/runner/work", emptyPoll)).status).toBe(200);

  const refused = await joinAs("mac-1");

  expect(refused.status).toBe(409);

  expect(await refused.json()).toEqual({
    error: "runner_online",
    message: "a runner named mac-1 is online here",
  });

  expect((await joinAs("mac-1", "builders")).status).toBe(200);
  expect((await asRunner(token, "/runner/work", emptyPoll)).status).toBe(200);
});

test("gives an offline runner's name to the next runner that joins under it, and lets the old one go", async () => {
  await server.close();
  startServer({ offlineAfterMs: 100 });
  const old = await runners.token("mac-1", "laptops");

  expect((await asRunner(old, "/runner/work", emptyPoll)).status).toBe(200);
  await server.clock.advance(150);

  const joined = await joinAs("mac-1");
  const { token } = (await joined.json()) as Joined;

  expect(joined.status).toBe(200);
  expect((await asRunner(old, "/runner/work", emptyPoll)).status).toBe(401);
  expect((await asRunner(token, "/runner/work", emptyPoll)).status).toBe(200);
});

test("keeps a runner that comes back with its own token, since that is no join", async () => {
  await server.close();
  startServer({ offlineAfterMs: 100 });
  const token = await runners.token("mac-1", "laptops");

  expect((await asRunner(token, "/runner/work", emptyPoll)).status).toBe(200);
  await server.clock.advance(150);
  expect((await asRunner(token, "/runner/work", emptyPoll)).status).toBe(200);
  expect((await joinAs("mac-1")).status).toBe(409);
  expect((await asRunner(token, "/runner/work", emptyPoll)).status).toBe(200);
});

test("tells open pages when a runner comes online, so its Environment shows it", async () => {
  await runners.key("laptops");

  const changes = await server.api("/api/changes");

  const topics: string[] = [];

  const reading = (async () => {
    for await (const event of readSse(changes)) {
      topics.push((event as { topic: string }).topic);
      if (topics.includes("environments")) {
        break;
      }
    }
  })();

  const token = await runners.token("mac-1", "laptops");
  await asRunner(token, "/runner/work", emptyPoll);
  await reading;

  expect(topics).toEqual(["environments"]);
});

test("reports the Sessions beyond the room an Environment's online runners have", async () => {
  await claimed("mac-1", { capacity: 1 });

  await startSession("/srv/a");
  const second = await startSession("/srv/b");

  expect(await unplaced()).toEqual([second]);
});

test("leaves a folder Session to the full runner that lists its folder", async () => {
  await claimed("mac-1", { folders: ["/srv/a"], capacity: 1 });
  await startSession("/srv/b");
  await claimed("mac-1", { folders: ["/srv/a"], capacity: 1 });

  await startSession("/srv/a/app");

  expect(await unplaced()).toEqual([]);
});

test("reports a clone Session whose runner went offline once its lease lapses", async () => {
  await server.close();
  startServer({ offlineAfterMs: 100 });
  await claimed("mac-1");

  const clone = await startSession({
    kind: "clone",
    repository: "https://example.com/app.git",
  });

  await claimed("mac-1");
  await server.clock.advance(150);
  const beforeLease = await unplaced();
  await server.clock.advance(leaseMs);

  expect(beforeLease).toEqual([]);
  expect(await unplaced()).toEqual([clone]);
});

test("leaves out a Session on a private host that no runner of the Environment reaches", async () => {
  const host = "github.acme.internal";

  await server.api("/api/settings/private-hosts", {
    method: "PUT",
    body: { hosts: [{ host, ca: null, teamWatch: false }] },
  });

  await poll("vm", { reach: [{ host, port: 443, reached: true }] });

  await startSession({
    kind: "clone",
    repository: `https://${host}/acme/payments.git`,
  });

  await poll("vm", { reach: [{ host, port: 443, reached: false }] });

  expect(await unplaced()).toEqual([]);
});

test("says what a queued Session waits for", async () => {
  const host = "github.acme.internal";

  await server.api("/api/settings/private-hosts", {
    method: "PUT",
    body: { hosts: [{ host, ca: null, teamWatch: false }] },
  });

  await poll("vm", { reach: [{ host, port: 443, reached: true }] });

  const clone = await startSession({
    kind: "clone",
    repository: `https://${host}/acme/payments.git`,
  });

  const folder = await startSession("/srv/a");

  await poll("vm", { reach: [{ host, port: 443, reached: false }] });

  const waitsFor = async (id: string): Promise<string | null> =>
    (await json<Session>(server.api(`/api/sessions/${id}`))).waitsFor;

  expect(await waitsFor(clone)).toBe(`a runner that reaches ${host}`);
  expect(await waitsFor(folder)).toBeNull();
});

test("wakes a sleeping clone Session whose runner went away on a runner the pool starts", async () => {
  startsRunners = true;
  const runner = await runners.token("mac-1", "laptops");

  const clone = await startSession({
    kind: "clone",
    repository: "https://example.com/app.git",
  });

  const work = await json<Work>(asRunner(runner, "/runner/work", emptyPoll));
  const attempt = work.start[0];

  await asRunner(attempt?.token, `/runner/sessions/${clone}/events`, {
    generation: attempt?.generation,
    events: [{ type: "status", status: "idle" }],
  });

  await server.clock.advance(31 * 60_000);
  await server.clock.advance(60_000);

  const sent = await server.api(`/api/sessions/${clone}/commands`, {
    body: { type: "message", text: "again" },
  });

  expect(sent.status).toBe(202);
  expect(await unplaced()).toEqual([clone]);
});

test("gives no work to a runner revoked while it waited for some", async () => {
  await server.close();
  startServer({ pollWaitMs: 10_000 });
  await runners.key("pods");

  const id = await environmentId("pods");
  const token = machines?.token(id, "pod-1");
  const waited = asRunner(token, "/runner/work", emptyPoll);

  await sleep(100);
  machines?.revoke(id, "pod-1");

  await server.api("/api/sessions", {
    body: {
      environment: id,
      workspace: { kind: "folder", path: "/srv/a" },
    },
  });

  expect((await waited).status).toBe(401);
});

test("gives a Session with a runner of its own only to that runner, which takes no other", async () => {
  await claimed("mac-1");

  const older = await startSession({
    kind: "clone",
    repository: "https://example.com/a.git",
  });

  const own = await startSession({
    kind: "clone",
    repository: "https://example.com/b.git",
  });

  const onPod = await claimed("pod-b", { session: own });
  const onMac = await claimed("mac-1");

  await json(
    server.api(`/api/sessions/${own}`, {
      method: "PATCH",
      body: { archived: true },
    }),
  );

  await startSession({
    kind: "clone",
    repository: "https://example.com/c.git",
  });

  const afterArchive = await claimed("pod-b", { session: own });

  expect(ids(onPod)).toEqual([own]);
  expect(ids(onMac)).toEqual([older]);
  expect(afterArchive).toEqual([]);
  expect(await unplaced()).toEqual([]);
});

test("keeps a Session with a runner of its own from every other runner", async () => {
  await claimed("mac-1");

  const own = await startSession({
    kind: "clone",
    repository: "https://example.com/a.git",
  });

  const full = { sessionId: "other", generation: 1 };
  await claimed("pod-a", { session: own, capacity: 1, running: [full] });

  const onMac = await claimed("mac-1");
  const onPod = await claimed("pod-a", { session: own });

  expect(onMac).toEqual([]);
  expect(ids(onPod)).toEqual([own]);
});

test("reports a Session whose own runner went offline", async () => {
  await server.close();
  startServer({ offlineAfterMs: 100 });
  const full = { sessionId: "other", generation: 1 };
  await claimed("mac-1", { capacity: 1, running: [full] });

  const own = await startSession({
    kind: "clone",
    repository: "https://example.com/a.git",
  });

  await claimed("pod-a", { session: own, capacity: 1, running: [full] });
  const whileOnline = await unplaced();
  await server.clock.advance(150);

  expect(whileOnline).toEqual([]);
  expect(await unplaced()).toEqual([own]);
});
