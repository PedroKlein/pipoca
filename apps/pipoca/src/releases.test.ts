import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerUpdate } from "@pipoca/protocol";
import { until } from "@pipoca/testing/until";
import { version } from "../package.json";
import { json, testServer, type TestServer } from "./testdata/harness";

const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
const nextPatch = `${String(major)}.${String(minor)}.${String(patch + 1)}`;
const nextMinor = `${String(major)}.${String(minor + 1)}.0`;

let github: Bun.Server<undefined>;
// The names of each request's headers.
let asked: (readonly string[])[];
let answer: () => Response;
let server: TestServer | undefined;

beforeEach(() => {
  asked = [];
  answer = () => Response.json([]);

  github = Bun.serve({
    port: 0,
    fetch: (request) => {
      asked.push([...request.headers.keys()].sort());

      return answer();
    },
  });
});

afterEach(async () => {
  await server?.close();
  await github.stop(true);
});

function start(options: Parameters<typeof testServer>[0] = {}): TestServer {
  server = testServer({
    updates: { releases: github.url.href, runsAs: "service" },
    ...options,
  });

  return server;
}

function release(
  tag: string,
  more: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> {
  return {
    tag_name: tag,
    body: `Notes of ${tag}`,
    html_url: `https://github.com/x/${tag}`,
    published_at: "2027-01-02T00:00:00Z",
    draft: false,
    prerelease: false,
    ...more,
  };
}

test("lists the releases newer than the one that runs, the newest first", async () => {
  answer = () =>
    Response.json([
      release(`v${nextPatch}`),
      release(`v${version}`),
      release("v0.0.1"),
      release("v99.0.0", { draft: true }),
      release("v98.0.0", { prerelease: true }),
      release("nightly"),
    ]);

  const { api } = start();

  await until(() => asked.length === 1);

  const found = await json<ServerUpdate>(
    api("/api/server/update/checks", { method: "POST" }),
  );

  expect(found).toMatchObject({
    version,
    runsAs: "service",
    error: null,
    needsSteps: false,
    newer: [{ version: nextPatch, notes: `Notes of v${nextPatch}` }],
  });

  answer = () =>
    Response.json([release(`v${nextPatch}`), release(`v${nextMinor}`)]);

  await api("/api/server/update/checks", { method: "POST" });

  const later = await json<ServerUpdate>(api("/api/server/update"));

  expect(later.needsSteps).toBe(true);

  expect(later.newer.map((each) => each.version)).toEqual([
    nextMinor,
    nextPatch,
  ]);

  for (const headers of asked) {
    expect(headers).toEqual([
      "accept",
      "accept-encoding",
      "connection",
      "host",
      "user-agent",
    ]);
  }
});

test("keeps what it knew when GitHub can't be reached, and says why", async () => {
  answer = () => Response.json([release(`v${nextPatch}`)]);

  const { api } = start();

  await api("/api/server/update/checks", { method: "POST" });
  answer = () => new Response("", { status: 403 });

  expect(
    await json<ServerUpdate>(
      api("/api/server/update/checks", { method: "POST" }),
    ),
  ).toMatchObject({
    error: "GitHub answered 403",
    newer: [{ version: nextPatch }],
  });
});

test("asks nobody when the config file turns it off", async () => {
  const configDir = await mkdtemp(join(tmpdir(), "releases-"));

  await writeFile(
    join(configDir, "pipoca.json"),
    JSON.stringify({ server: { checkForUpdates: false } }),
  );

  const { api } = start({ configDir });

  const found = await json<ServerUpdate>(
    api("/api/server/update/checks", { method: "POST" }),
  );

  await rm(configDir, { recursive: true });
  expect(found).toMatchObject({ checks: false, newer: [] });
  expect(asked).toEqual([]);
});
