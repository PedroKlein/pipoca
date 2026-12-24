import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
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
import type { ServerUpdate } from "@pipoca/protocol";
import { until } from "@pipoca/testing/until";
import { version } from "../package.json";
import { json, testServer, type TestServer } from "./testdata/harness";
import { type Signer, signer } from "./testdata/minisign";
import { lastBackup, restoreBackup } from "./updater";

const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
const next = `${String(major)}.${String(minor)}.${String(patch + 1)}`;
const file = `pipoca-${process.platform}-${process.arch}`;
const key = signer();

let root: string;
let binary: string;
let github: Bun.Server<undefined>;
let served: Map<string, string>;
let restarts: number;
let server: TestServer;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "updater-"));
  binary = join(root, "bin", "pipoca");
  served = new Map();
  restarts = 0;

  await mkdir(join(root, "bin"));
  await writeFile(binary, "the old one");

  github = Bun.serve({
    port: 0,
    fetch: (request) => {
      const text = served.get(new URL(request.url).pathname);

      return new Response(text ?? "", {
        status: text === undefined ? 404 : 200,
      });
    },
  });

  server = start();
});

afterEach(async () => {
  await server.close();
  await github.stop(true);
  await rm(root, { recursive: true, force: true });
});

function start(cookie?: string): TestServer {
  return testServer({
    database: join(root, "server.db"),
    configDir: join(root, "config"),
    ...(cookie !== undefined && { cookie }),
    restart: () => {
      restarts++;
    },
    updates: {
      releases: new URL("/list", github.url).href,
      runsAs: "service",
      install: {
        downloads: new URL("/files", github.url).href,
        publicKey: key.publicKey,
        binary,
      },
    },
  });
}

async function publish(
  release: string,
  {
    says = release,
    signs = key,
    comment = `timestamp:1\tfile:SHA256SUMS\tversion:${release}`,
    sum,
  }: {
    readonly says?: string;
    readonly signs?: Signer;
    readonly comment?: string;
    readonly sum?: string;
  } = {},
): Promise<void> {
  const script = `#!/bin/sh\necho ${says}\n`;
  const made = createHash("sha256").update(script).digest("hex");
  const sums = `${"0".repeat(64)}  pipoca-other\n${sum ?? made}  ${file}\n`;

  served.set(`/files/v${release}/${file}`, script);
  served.set(`/files/v${release}/SHA256SUMS`, sums);
  served.set(`/files/v${release}/SHA256SUMS.sig`, signs.sign(sums, comment));

  served.set(
    "/list",
    JSON.stringify([
      {
        tag_name: `v${release}`,
        body: "",
        html_url: "https://github.com/x",
        published_at: null,
        draft: false,
        prerelease: false,
      },
    ]),
  );

  await server.api("/api/server/update/checks", { method: "POST" });
}

async function update(
  body: Readonly<Record<string, unknown>>,
): Promise<{ readonly status: number; readonly text: string }> {
  const response = await server.api("/api/server/update", { body });

  return { status: response.status, text: await response.text() };
}

async function tokens(): Promise<readonly string[]> {
  return (
    await json<readonly { readonly name: string }[]>(
      server.api("/api/me/access-tokens"),
    )
  ).map(({ name }) => name);
}

test("puts a signed release in place, restarts, and can go back to all there was", async () => {
  await publish(next);
  await server.api("/api/me/access-tokens", { body: { name: "Before" } });
  await writeFile(join(root, "config", "note.txt"), "before");

  expect(
    await json<ServerUpdate>(server.api("/api/server/update")),
  ).toMatchObject({ installs: true, running: 0 });

  expect(await update({ version: next })).toEqual({ status: 202, text: "" });
  await until(() => restarts === 1);

  const [run, backup] = await Promise.all([
    Bun.$`${binary} --version`.text(),
    lastBackup(join(root, "server.db")),
  ]);

  expect(run.trim()).toBe(next);
  expect(backup).toMatchObject({ from: version, to: next });

  await server.api("/api/me/access-tokens", { body: { name: "After" } });
  await writeFile(join(root, "config", "note.txt"), "after");
  await writeFile(join(root, "config", "new.txt"), "after");

  const cookie = await server.signedIn();
  await server.close();

  if (backup === undefined) {
    throw new Error("no backup");
  }

  await restoreBackup(backup);
  server = start(cookie);

  expect(await tokens()).toEqual(["Before"]);
  expect(await readFile(binary, "utf8")).toBe("the old one");

  expect(await readFile(join(root, "config", "note.txt"), "utf8")).toBe(
    "before",
  );

  expect(await readdir(join(root, "config"))).not.toContain("new.txt");
  expect(await lastBackup(join(root, "server.db"))).toBeUndefined();

  expect(
    (await readdir(root)).filter((name) => /restored|undone|backup/.test(name)),
  ).toEqual([]);
});

test.each([
  ["another key signed it", { signs: signer() }, "didn't sign"],
  [
    "the signature is of an older release",
    { comment: `timestamp:1\tfile:SHA256SUMS\tversion:${version}` },
    "didn't sign",
  ],
  ["the file isn't the signed one", { sum: "1".repeat(64) }, "checksum"],
  ["it doesn't run here", { says: "nothing" }, "doesn't run"],
])("changes nothing when %s", async (_why, wrong, said) => {
  await publish(next, wrong);

  const { status, text } = await update({ version: next });

  expect(status).toBe(502);
  expect(text).toContain(said);
  expect(text).toContain(`still runs ${version}`);
  expect(await readFile(binary, "utf8")).toBe("the old one");
  expect(await readdir(join(root, "bin"))).toEqual(["pipoca"]);
  expect(await lastBackup(join(root, "server.db"))).toBeUndefined();
  expect(restarts).toBe(0);
});

test("asks for the steps of a release that raises the minor version, and for the newest one", async () => {
  const release = `${String(major)}.${String(minor + 1)}.0`;

  await publish(release);

  expect((await update({ version: release })).status).toBe(400);
  expect((await update({ version: next, stepsDone: true })).status).toBe(409);
  expect(restarts).toBe(0);

  expect((await update({ version: release, stepsDone: true })).status).toBe(
    202,
  );

  await until(() => restarts === 1);
});
