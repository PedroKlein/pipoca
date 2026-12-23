import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Assignment,
  type Environment,
  protocolVersion,
  readSseEvents,
  type Session,
  versionHeader,
} from "@pipoca/protocol";
import { runnerCredentials } from "./testdata/runners";
import { json, testServer, type TestServer } from "./testdata/harness";

let root: string;
let server: TestServer;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "outbox-ack-"));

  server = testServer({
    database: join(root, "server.db"),
    configDir: join(root, "config"),
    runners: { pollWaitMs: 0 },
  });
});

afterEach(async () => {
  await server.close();
  await rm(root, { recursive: true, force: true });
});

const runnerHeaders = (token: string): Record<string, string> => ({
  [versionHeader]: String(protocolVersion),
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
});

async function claimed(): Promise<{
  readonly token: string;
  readonly assigned: Assignment;
}> {
  const token = await runnerCredentials(server, server.signedIn).token(
    "laptop",
  );

  const environments = await json<Environment[]>(
    server.api("/api/environments"),
  );

  await json<Session>(
    server.api("/api/sessions", {
      body: {
        environment: environments.find(({ name }) => name === "laptop")?.id,
        workspace: { kind: "folder", path: root },
      },
    }),
  );

  return { token, assigned: await claim(token) };
}

async function claim(token: string): Promise<Assignment> {
  const {
    start: [assigned],
  } = await json<{ start: readonly Assignment[] }>(
    fetch(new URL("/runner/work", server.url), {
      method: "POST",
      headers: runnerHeaders(token),
      body: JSON.stringify({ running: [], folders: [], models: [] }),
    }),
  );

  if (assigned === undefined) {
    throw new Error("no Session was assigned");
  }

  return assigned;
}

async function call(
  token: string,
  { sessionId, generation }: Assignment,
  path: string,
  body: object,
): Promise<void> {
  const response = await fetch(
    new URL(`/runner/sessions/${sessionId}/${path}`, server.url),
    {
      method: "POST",
      headers: runnerHeaders(token),
      body: JSON.stringify({ generation, ...body }),
    },
  );

  if (!response.ok) {
    throw new Error(`${path} answered ${String(response.status)}`);
  }
}

// The first command a new stream of the Session's commands brings.
async function firstOn(
  token: string,
  { sessionId, generation }: Assignment,
): Promise<{ readonly id?: string; readonly data: unknown }> {
  const stream = await fetch(
    new URL(
      `/runner/sessions/${sessionId}/commands?generation=${String(generation)}`,
      server.url,
    ),
    { headers: runnerHeaders(token) },
  );

  for await (const event of readSseEvents(stream, 3000)) {
    return event;
  }

  throw new Error("the stream ended");
}

test("sends a tool result again on the next stream until the host acknowledges it", async () => {
  const { token, assigned } = await claimed();

  const lost = firstOn(token, assigned);

  await call(token, assigned, "tool-calls", {
    id: "c1",
    name: "gone",
    input: {},
  });

  const written = await lost;

  const again = await firstOn(token, assigned);

  await call(token, assigned, "acks", { seq: Number(again.id) });
  const next = firstOn(token, assigned);

  await call(token, assigned, "tool-calls", {
    id: "c2",
    name: "gone",
    input: {},
  });

  expect(again).toEqual(written);

  expect(written.data).toMatchObject({
    type: "tool_result",
    id: "c1",
    result: { isError: true },
  });

  expect((await next).data).toMatchObject({ type: "tool_result", id: "c2" });
});

test("sends a person's message again when the connection it went out on was already dead", async () => {
  const { token, assigned } = await claimed();

  const say = async (text: string): Promise<number> =>
    (
      await server.api(`/api/sessions/${assigned.sessionId}/commands`, {
        body: { type: "message", text, delivery: "steer" },
      })
    ).status;

  const reached = firstOn(token, assigned);
  await say("hello");
  await call(token, assigned, "acks", { seq: Number((await reached).id) });

  const stream = await fetch(
    new URL(
      `/runner/sessions/${assigned.sessionId}/commands?generation=${String(assigned.generation)}`,
      server.url,
    ),
    { headers: runnerHeaders(token) },
  );

  expect(await say("fix the login bug")).toBe(202);

  const again = await firstOn(token, assigned);
  await stream.body?.cancel();

  expect(again.data).toMatchObject({
    type: "message",
    text: "fix the login bug",
    delivery: "steer",
  });

  await call(token, assigned, "acks", { seq: Number(again.id) });

  const next = firstOn(token, assigned);
  await say("thanks");

  expect((await next).data).toMatchObject({ type: "message", text: "thanks" });
});

test("wakes a sleeping Session for what its next attempt can do, and for nothing else", async () => {
  const { token, assigned } = await claimed();
  const path = `/api/sessions/${assigned.sessionId}`;

  const tell = async (command: object): Promise<number> =>
    (await server.api(`${path}/commands`, { body: command })).status;

  const status = async (): Promise<string> =>
    (await json<Session>(server.api(path))).status;

  await call(token, assigned, "events", {
    events: [{ type: "status", status: "idle" }],
  });

  await server.clock.advance(32 * 60_000);
  // Its runner was quiet meanwhile, and shows online again.
  await claim(token).catch(() => undefined);

  expect(await status()).toBe("sleeping");
  expect(await tell({ type: "abort" })).toBe(202);
  expect(await tell({ type: "ui_columns", columns: 80 })).toBe(409);
  expect(await status()).toBe("sleeping");

  expect(await tell({ type: "set_thinking", level: "low" })).toBe(202);
  expect(await tell({ type: "set_thinking", level: "high" })).toBe(202);
  expect(await status()).toBe("queued");

  const woken = await claim(token);

  expect((await firstOn(token, woken)).data).toMatchObject({
    type: "set_thinking",
    level: "high",
  });
});

test("a Session stays awake while a plugin's work goes on between turns", async () => {
  const { token, assigned } = await claimed();

  const status = async (): Promise<string> =>
    (await json<Session>(server.api(`/api/sessions/${assigned.sessionId}`)))
      .status;

  const publish = async (working: boolean): Promise<void> =>
    call(token, assigned, "events", {
      events: [
        {
          type: "plugin",
          plugin: "subagents",
          key: "runs",
          data: [],
          ...(working && { working }),
        },
      ],
    });

  await call(token, assigned, "events", {
    events: [{ type: "status", status: "idle" }],
  });

  await publish(true);
  await server.clock.advance(32 * 60_000);

  expect(await status()).toBe("idle");

  await publish(false);
  await server.clock.advance(60_000);

  expect(await status()).toBe("sleeping");
});
