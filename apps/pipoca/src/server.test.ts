import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  definePlugin,
  defineServer,
  type ServerContext,
  Type,
} from "@pipoca/plugins";
import { eventBus, type ServerPart } from "@pipoca/plugins/host";
import {
  type Assignment,
  protocolVersion,
  type Session,
  versionHeader,
  type WorkPoll,
} from "@pipoca/protocol";
import { type Log, systemClock, systemTimer } from "@pipoca/protocol";
import { type PluginHost, startPlugins } from "@pipoca/pluginhost";
import { ProfileFolders, Profiles } from "@pipoca/profiles";
import { Sessions, type SessionStore } from "@pipoca/sessions";
import {
  Environments,
  type EnvironmentsOptions,
  RunnerCredentials,
} from "@pipoca/environments";
import { People, SignIn } from "@pipoca/people";
import { type Changes, changeFeed } from "./changes";
import { createApi } from "./server/http/api";
import type { Auth } from "./server/http/deps";
import { setups } from "./setups";
import { readSse } from "@pipoca/protocol";
import { openStore, type Store } from "./sqlite/store";
import { firstUserCookie } from "./testdata/sign-in";

// No folder: only the shared default Profile, which is plain Pi.
const noProfiles = new ProfileFolders(
  "/nonexistent/profiles",
  () => undefined,
  { seal: (text) => text, open: (sealed) => sealed },
);

// Sessions and their Environments, wired as serve wires them.
function domainsOf(
  store: Store,
  timing: Pick<EnvironmentsOptions, "pollWaitMs" | "offlineAfterMs"> = {},
  sessionStore: SessionStore = store.sessions,
  log: Log = () => undefined,
): { readonly sessions: Sessions; readonly environments: Environments } {
  const environments: Environments = new Environments(store.environments, {
    ...timing,
    sessions: () => ({
      running: (provider, runner) => sessions.running(provider, runner),
      inUse: (id) => sessions.inUse(id),
      removed: () => undefined,
    }),
    onlineChanged: (provider, runner) => {
      sessions.runnerChanged(provider, runner);
    },
  });

  const sessions: Sessions = new Sessions(sessionStore, environments, {
    log,
  });

  return { sessions, environments };
}

function blobsDir(): string {
  return mkdtempSync(join(tmpdir(), "pipoca-blobs-"));
}

function authOf(store: Store): Auth {
  const people = new People(store.people);

  return {
    people,
    signIn: new SignIn(people, store.people),
    runners: new RunnerCredentials(store.credentials),
  };
}

function createHandler(
  auth: Auth,
  sessions: Sessions,
  environments: Environments,
  profiles: Profiles,
  plugins: PluginHost,
  changes: Changes,
  checkStore: () => void,
  log: Log,
): (request: Request) => Promise<Response> {
  return createApi({
    ...auth,
    sessions,
    environments,
    profiles,
    plugins,
    setups: setups(systemClock.now, undefined),
    changes,
    clock: systemClock,
    checkStore,
    log,
  }).handle;
}

test("goes on checking for idle Sessions after a check fails", async () => {
  const store = openStore(":memory:", undefined, noProfiles);
  const logged: string[] = [];
  const checks: (() => Promise<void>)[] = [];

  const { environments } = domainsOf(store);

  const failing: Pick<Environments, "all"> = {
    all: () => {
      throw new Error("database is locked");
    },
  };

  const sessions = new Sessions(
    store.sessions,
    Object.assign(Object.create(environments) as Environments, failing),
    {
      log: (message, fields) => {
        logged.push(`${message} ${JSON.stringify(fields)}`);
      },
      timer: {
        after: (_ms, fire) => {
          checks.push(fire);

          return () => undefined;
        },
      },
    },
  );

  await checks[0]?.();

  expect(checks).toHaveLength(2);
  expect(logged.join()).toContain("database is locked");

  sessions.close();
  store.close();
});

test("reports unhealthy when the database can't be read, keeping why in the log", async () => {
  const store = openStore(":memory:", undefined, noProfiles);
  const logged: string[] = [];

  const { sessions, environments } = domainsOf(store);
  const people = new People(store.people);

  const handler = createHandler(
    {
      people,
      signIn: new SignIn(people, store.people),
      runners: new RunnerCredentials(store.credentials),
    },
    sessions,
    environments,
    new Profiles(noProfiles, store.profiles),
    startPlugins([], {
      sessions,
      environments,
      runners: { token: () => "pct_test", revoke: () => undefined },
      events: eventBus(() => undefined),
      changes: () => undefined,
      manifests: [],
      store: store.plugin,
      blobsDir: blobsDir(),
      dataDir: blobsDir(),
      dataFailure: store.pluginFailure,
      resetData: store.resetPlugin,
      switches: {
        get: () => ({}),
        set: () => undefined,
        lockedIn: () => undefined,
      },
      config: (name) => ({
        get: () => undefined,
        set: () => undefined,
        lockedIn: () => undefined,
        dir: name,
      }),
      api: () => {
        throw new Error("no toolsets here");
      },
      auth: {
        users: () => [],
        create: () => undefined,
        setAdmin: () => undefined,
        refuse: () => undefined,
        invited: () => undefined,
        acceptInvite: () => undefined,
        passwordLogin: () => true,
        startSession: () => undefined,
      },
      definitions: [],
      servers: [],
      url: () => new URL("http://pipoca"),
      schedules: store.schedules,
      clock: systemClock,
      timer: systemTimer,
      signal: new AbortController().signal,
      log: () => undefined,
    }),
    changeFeed(),
    store.check,
    (message, fields) => {
      logged.push(`${message} ${JSON.stringify(fields)}`);
    },
  );

  store.close();

  const response = await handler(new Request("http://127.0.0.1/healthz"));

  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ status: "unavailable" });
  expect(logged.join("\n")).toContain("database unavailable");
});

function echo(answered: Promise<void> = Promise.resolve()): ServerPart {
  return defineServer(
    definePlugin({ id: "echo", title: "Echo", description: "" }),
    ({ tools }) => {
      tools.define({
        name: "echo",
        description: "Says its input back",
        params: Type.Object({ say: Type.Optional(Type.String()) }),
        run: async (input) => {
          await answered;

          return JSON.stringify(input);
        },
      });
    },
  );
}

const poll: WorkPoll = { running: [], folders: [], models: [] };

function startServer(
  log: Log,
  { offlineAfterMs = 30_000, plugin = echo() } = {},
): {
  readonly call: (
    path: string,
    body?: unknown,
    method?: string,
  ) => Promise<Response>;
  readonly claim: () => Promise<Assignment>;
  readonly stop: () => void;
} {
  const store = openStore(":memory:", undefined, noProfiles);

  const { sessions, environments } = domainsOf(
    store,
    { pollWaitMs: 0, offlineAfterMs },
    store.sessions,
    log,
  );

  const stopped = new AbortController();
  const auth = authOf(store);

  const handler = createHandler(
    auth,
    sessions,
    environments,
    new Profiles(noProfiles, store.profiles),
    startPlugins([plugin.plugin.id], {
      sessions,
      environments,
      runners: { token: () => "pct_test", revoke: () => undefined },
      events: eventBus(() => undefined),
      changes: () => undefined,
      manifests: [{ id: "echo", title: "Echo", description: "" }],
      store: store.plugin,
      blobsDir: blobsDir(),
      dataDir: blobsDir(),
      dataFailure: store.pluginFailure,
      resetData: store.resetPlugin,
      switches: {
        get: () => ({}),
        set: () => undefined,
        lockedIn: () => undefined,
      },
      config: (name) => ({
        get: () => undefined,
        set: () => undefined,
        lockedIn: () => undefined,
        dir: name,
      }),
      api: () => {
        throw new Error("no toolsets here");
      },
      auth: {
        users: () => [],
        create: () => undefined,
        setAdmin: () => undefined,
        refuse: () => undefined,
        invited: () => undefined,
        acceptInvite: () => undefined,
        passwordLogin: () => true,
        startSession: () => undefined,
      },
      definitions: [plugin.plugin],
      servers: [plugin],
      url: () => new URL("http://pipoca"),
      schedules: store.schedules,
      clock: systemClock,
      timer: systemTimer,
      signal: stopped.signal,
      log,
    }),
    changeFeed(),
    store.check,
    () => undefined,
  );

  const cookie = firstUserCookie(
    handler,
    "http://127.0.0.1",
    auth.signIn.setupToken ?? "",
  ).then((signedIn) => {
    store.environments.ensureEnvironment(
      "local",
      store.people.users()[0]?.id ?? "",
    );

    return signedIn;
  });

  const token = auth.runners.ownRunnerToken("local", "local");

  const call = async (
    path: string,
    body?: unknown,
    method = body === undefined ? "GET" : "POST",
  ): Promise<Response> =>
    handler(
      new Request(`http://127.0.0.1${path}`, {
        method,
        headers: {
          [versionHeader]: String(protocolVersion),
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          cookie: await cookie,
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
    );

  return {
    call,
    claim: async () => {
      await call("/runner/work", poll);

      await call("/api/sessions", {
        workspace: { kind: "folder", path: "/srv/app" },
      });

      const work = (await (await call("/runner/work", poll)).json()) as {
        start: Assignment[];
      };

      const [assignment] = work.start;
      if (!assignment) {
        throw new Error("no session was assigned");
      }

      return assignment;
    },
    stop: () => {
      stopped.abort();
      environments.close();
      store.close();
    },
  };
}

test("delivers a server tool's result that finished while the command stream was away", async () => {
  const server = startServer(() => undefined);
  const { sessionId, generation } = await server.claim();

  const called = await server.call(`/runner/sessions/${sessionId}/tool-calls`, {
    generation,
    id: "call-1",
    name: "echo",
    input: { say: "hi" },
  });

  await sleep(0);

  const stream = await server.call(
    `/runner/sessions/${sessionId}/commands?generation=${String(generation)}`,
  );

  const commands: unknown[] = [];
  for await (const command of readSse(stream, 3000)) {
    commands.push(command);
    break;
  }

  await server.call(`/api/sessions/${sessionId}`, { archived: true }, "PATCH");
  server.stop();

  expect(called.status).toBe(202);

  expect(commands).toEqual([
    {
      actor: "plugin:echo",
      type: "tool_result",
      id: "call-1",
      result: { text: '{"say":"hi"}', isError: false },
    },
  ]);
});

test("drops and logs a waiting tool result once its Session is archived", async () => {
  const { promise: dropped, resolve } =
    Promise.withResolvers<Readonly<Record<string, unknown>>>();

  const server = startServer((message, fields) => {
    if (message === "message to a Session dropped") {
      resolve(fields ?? {});
    }
  });

  const { sessionId, generation } = await server.claim();

  await server.call(`/runner/sessions/${sessionId}/tool-calls`, {
    generation,
    id: "call-1",
    name: "echo",
    input: {},
  });

  await sleep(0);
  await server.call(`/api/sessions/${sessionId}`, { archived: true }, "PATCH");

  expect(await dropped).toEqual({
    sessionId,
    plugin: "echo",
    kind: "tool_result",
    generation,
    callId: "call-1",
    reason: "archived",
  });

  server.stop();
});

test("holds a message sent before the session's runner connects and delivers it when it does", async () => {
  const server = startServer(() => undefined);
  await server.call("/runner/work", poll);

  const created = (await (
    await server.call("/api/sessions", {
      workspace: { kind: "folder", path: "/srv/app" },
    })
  ).json()) as Session;

  const sent = await server.call(`/api/sessions/${created.id}/commands`, {
    type: "message",
    text: "hi early",
  });

  const work = (await (await server.call("/runner/work", poll)).json()) as {
    start: Assignment[];
  };

  const generation = work.start[0]?.generation ?? 0;

  const stream = await server.call(
    `/runner/sessions/${created.id}/commands?generation=${String(generation)}`,
  );

  const commands: unknown[] = [];
  for await (const command of readSse(stream, 3000)) {
    commands.push(command);
    break;
  }

  await server.call(`/api/sessions/${created.id}`, { archived: true }, "PATCH");
  server.stop();

  expect(sent.status).toBe(202);

  expect(commands).toEqual([
    expect.objectContaining({ type: "message", text: "hi early" }),
  ]);
});

test("keeps a held message for the next attempt when the runner restarts before it connects", async () => {
  const server = startServer(() => undefined);
  await server.call("/runner/work", poll);

  const created = (await (
    await server.call("/api/sessions", {
      workspace: { kind: "folder", path: "/srv/app" },
    })
  ).json()) as Session;

  await server.call(`/api/sessions/${created.id}/commands`, {
    type: "message",
    text: "hi early",
  });

  await server.call("/runner/work", poll);

  const restarted = (await (
    await server.call("/runner/work", poll)
  ).json()) as {
    start: Assignment[];
  };

  const generation = restarted.start[0]?.generation ?? 0;

  const stream = await server.call(
    `/runner/sessions/${created.id}/commands?generation=${String(generation)}`,
  );

  const commands: unknown[] = [];
  for await (const command of readSse(stream, 3000)) {
    commands.push(command);
    break;
  }

  await server.call(`/api/sessions/${created.id}`, { archived: true }, "PATCH");
  server.stop();

  expect(generation).toBe(2);

  expect(commands).toEqual([
    expect.objectContaining({ type: "message", text: "hi early" }),
  ]);
});

const offlineAfterMs = 100;

test("refuses messages from when the provider goes offline until a new command stream replaces one that never closed", async () => {
  const server = startServer(() => undefined, { offlineAfterMs });
  const { sessionId, generation } = await server.claim();

  // Nobody reads this stream, like one whose tunnel died without closing.
  await server.call(
    `/runner/sessions/${sessionId}/commands?generation=${String(generation)}`,
  );

  await sleep(offlineAfterMs * 2);

  const view = (await (
    await server.call(`/api/sessions/${sessionId}`)
  ).json()) as Session;

  const whileOffline = await server.call(
    `/api/sessions/${sessionId}/commands`,
    { type: "message", text: "hi" },
  );

  await server.call("/runner/work", {
    ...poll,
    running: [{ sessionId, generation }],
  });

  const beforeReconnect = await server.call(
    `/api/sessions/${sessionId}/commands`,
    { type: "message", text: "hi again" },
  );

  await server.call(`/api/sessions/${sessionId}`, { archived: true }, "PATCH");
  server.stop();

  expect(view.online).toBe(false);
  expect(whileOffline.status).toBe(409);

  expect(await whileOffline.json()).toEqual({
    error: "offline",
    message: "The Session's runner is offline.",
  });

  expect(beforeReconnect.status).toBe(409);

  expect(await beforeReconnect.json()).toEqual({
    error: "offline",
    message: "The Session's runner is offline.",
  });
});

test("delivers a server tool's result that finished while the provider was offline with a command stream that never closed", async () => {
  let answer = (): void => undefined;

  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });

  const server = startServer(() => undefined, {
    offlineAfterMs,
    plugin: echo(answered),
  });

  const { sessionId, generation } = await server.claim();
  const commandsPath = `/runner/sessions/${sessionId}/commands?generation=${String(generation)}`;

  // Nobody reads this stream, like one whose tunnel died without closing.
  await server.call(commandsPath);

  await server.call(`/runner/sessions/${sessionId}/tool-calls`, {
    generation,
    id: "call-1",
    name: "echo",
    input: { say: "hi" },
  });

  await sleep(offlineAfterMs * 2);
  answer();
  await sleep(0);

  const polling = setInterval(() => {
    void server.call("/runner/work", {
      ...poll,
      running: [{ sessionId, generation }],
    });
  }, offlineAfterMs / 5);

  const stream = await server.call(commandsPath);

  const commands: unknown[] = [];
  for await (const command of readSse(stream, 3000)) {
    commands.push(command);
    break;
  }

  clearInterval(polling);
  await server.call(`/api/sessions/${sessionId}`, { archived: true }, "PATCH");
  server.stop();

  expect(commands).toEqual([
    {
      actor: "plugin:echo",
      type: "tool_result",
      id: "call-1",
      result: { text: '{"say":"hi"}', isError: false },
    },
  ]);
});

test("lists a plugin's own Sessions only while the plugin is on", async () => {
  const store = openStore(":memory:", undefined, noProfiles);
  const { sessions, environments } = domainsOf(store, { pollWaitMs: 0 });
  let context: ServerContext | undefined;

  const keeper = defineServer(
    definePlugin({ id: "keeper", title: "Keeper", description: "" }),
    (registered) => {
      context = registered;
    },
  );

  const auth = authOf(store);
  let cookie: Promise<string> | undefined;

  const handler = (
    enabled: readonly string[],
  ): ((path: string) => Promise<Session[]>) => {
    const handle = createHandler(
      auth,
      sessions,
      environments,
      new Profiles(noProfiles, store.profiles),
      startPlugins(enabled, {
        sessions,
        environments,
        runners: { token: () => "pct_test", revoke: () => undefined },
        events: eventBus(() => undefined),
        changes: () => undefined,
        manifests: [{ id: "keeper", title: "Keeper", description: "" }],
        store: store.plugin,
        blobsDir: blobsDir(),
        dataDir: blobsDir(),
        dataFailure: store.pluginFailure,
        resetData: store.resetPlugin,
        switches: {
          get: () => ({}),
          set: () => undefined,
          lockedIn: () => undefined,
        },
        config: (name) => ({
          get: () => undefined,
          set: () => undefined,
          lockedIn: () => undefined,
          dir: name,
        }),
        api: () => {
          throw new Error("no toolsets here");
        },
        auth: {
          users: () => [],
          create: () => undefined,
          setAdmin: () => undefined,
          refuse: () => undefined,
          invited: () => undefined,
          acceptInvite: () => undefined,
          passwordLogin: () => true,
          startSession: () => undefined,
        },
        definitions: [keeper.plugin],
        servers: [keeper],
        url: () => new URL("http://pipoca"),
        schedules: store.schedules,
        clock: systemClock,
        timer: systemTimer,
        signal: new AbortController().signal,
        log: () => undefined,
      }),
      changeFeed(),
      store.check,
      () => undefined,
    );

    const signedIn = (cookie ??= firstUserCookie(
      handle,
      "http://127.0.0.1",
      auth.signIn.setupToken ?? "",
    ));

    return async (path) =>
      (await (
        await handle(
          new Request(`http://127.0.0.1${path}`, {
            headers: { cookie: await signedIn },
          }),
        )
      ).json()) as Session[];
  };

  const on = handler(["keeper"]);
  const workspace = { kind: "folder", path: "/srv/app" } as const;

  await on("/api/sessions");

  store.environments.ensureEnvironment(
    "local",
    store.people.users()[0]?.id ?? "",
  );

  const owned = context?.sessions.start({
    actor: "plugin:keeper",
    workspace,
    key: "k1",
  });

  const plain = sessions.start({ actor: "plugin:keeper", workspace });

  const other = context?.sessions.start({
    actor: "plugin:keeper",
    workspace,
    key: "k2",
  });

  if (!owned || !plain.ok || !other) {
    throw new Error("sessions not started");
  }

  const ids = (list: readonly Session[]): string[] =>
    list.map(({ id }) => id).toSorted();

  expect(owned.plugin).toEqual({ id: "keeper", key: "k1" });
  expect(ids(await on("/api/sessions"))).toEqual(ids([plain.value]));

  expect(ids(await on("/api/sessions?plugins=true"))).toEqual(
    ids([owned, plain.value, other]),
  );

  expect(ids(context?.sessions.owned("k1") ?? [])).toEqual(ids([owned]));

  expect(ids(await handler([])("/api/sessions"))).toEqual(
    ids([owned, plain.value, other]),
  );

  environments.close();
  store.close();
});

test("fails only the Session whose Profile can't be read when a runner claims work", async () => {
  const store = openStore(":memory:", undefined, noProfiles);
  let reads = 0;

  const { sessions, environments } = domainsOf(
    store,
    { pollWaitMs: 0 },
    {
      ...store.sessions,
      profileFiles: (id, personId) => {
        reads++;
        if (reads === 1) {
          throw new Error("EIO: i/o error, read");
        }

        return store.sessions.profileFiles(id, personId);
      },
    },
  );

  const runner = { name: "vm", environment: "local" };

  store.people.insertUser({
    id: "ana",
    name: "ana",
    admin: true,
    passwordHash: "",
    createdAt: new Date().toISOString(),
  });

  store.environments.ensureEnvironment("local", "ana");

  const start = (path: string): string => {
    const started = sessions.start({
      workspace: { kind: "clone", repository: `https://example.com/${path}` },
      actor: "plugin:test",
    });

    if (!started.ok) {
      throw new Error(started.reason);
    }

    return started.value.id;
  };

  const broken = start("broken.git");
  const fine = start("fine.git");

  const claimed = await sessions.claim(
    runner,
    poll,
    new AbortController().signal,
  );

  const failed = sessions.get(broken);
  environments.close();
  store.close();

  expect(claimed.start.map(({ sessionId }) => sessionId)).toEqual([fine]);

  expect(failed).toMatchObject({
    status: "failed",
    error: "EIO: i/o error, read",
  });
});
