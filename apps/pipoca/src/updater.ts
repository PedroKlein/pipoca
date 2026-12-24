import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  cp,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { errorText, type Log } from "@pipoca/protocol";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { version as running } from "../package.json";
import { signedComment } from "./signature";

const downloadMs = 15 * 60_000;

// Nothing changed: the server runs on as it did.
export class UpdateFailed extends Error {}

export interface Install {
  // Where the binary of the server is, which the new one replaces.
  readonly binary: string;
  readonly database: string;
  readonly configDir: string;
}

const backup = Type.Object({
  from: Type.String(),
  to: Type.String(),
  at: Type.String(),
  binary: Type.String(),
  database: Type.String(),
  configDir: Type.String(),
});

type Backup = Static<typeof backup>;

// Puts a release in place of the running binary, for the next start, after
// checking who signed it and backing up what it may change (ADR 0092).
export async function installRelease(
  version: string,
  install: Install,
  {
    downloads,
    publicKey,
    now,
    log,
  }: {
    // The folder of each release is its tag.
    readonly downloads: string;
    readonly publicKey: string;
    readonly now: () => number;
    readonly log: Log;
  },
): Promise<void> {
  const { binary, database, configDir } = install;
  const downloaded = `${binary}.download`;
  const folder = backupFolder(database);
  const fresh = `${folder}.new`;
  const release = `${downloads}/v${version}`;
  const file = `pipoca-${process.platform}-${process.arch}`;
  const previous = `${folder}.old`;

  try {
    const wanted = await signedSum(release, file, version, publicKey);

    log("downloading a release", { version, file });

    if ((await download(`${release}/${file}`, downloaded)) !== wanted) {
      throw new UpdateFailed(`${file} doesn't match its signed checksum.`);
    }

    await chmod(downloaded, 0o755);
    await checkRuns(downloaded, version);

    await rm(fresh, { recursive: true, force: true });
    await mkdir(fresh, { recursive: true, mode: 0o700 });
    copyDatabase(database, join(fresh, "server.db"));
    await chmod(join(fresh, "server.db"), 0o600);
    await cp(configDir, join(fresh, "config"), { recursive: true });
    await copyFile(binary, join(fresh, "pipoca"));

    const made: Backup = {
      ...install,
      from: running,
      to: version,
      at: new Date(now()).toISOString(),
    };

    await writeFile(join(fresh, "backup.json"), JSON.stringify(made));
    await rm(previous, { recursive: true, force: true });
    await moved(folder, previous);
    await rename(fresh, folder);

    try {
      await rename(downloaded, binary);
    } catch (error) {
      await rm(folder, { recursive: true, force: true });
      await moved(previous, folder);
      throw error;
    }

    await rm(previous, { recursive: true, force: true });
    log("release installed", { from: running, version, backup: folder });
  } catch (error) {
    await rm(downloaded, { force: true });
    await rm(fresh, { recursive: true, force: true });
    log("update failed", { version, error: errorText(error) });

    throw error instanceof UpdateFailed
      ? error
      : new UpdateFailed(errorText(error));
  }
}

// What the last update left to go back to, if anything.
export async function lastBackup(
  database: string,
): Promise<Backup | undefined> {
  const text = await readFile(
    join(backupFolder(database), "backup.json"),
    "utf8",
  ).catch(() => undefined);

  return text === undefined ? undefined : Value.Parse(backup, JSON.parse(text));
}

// Puts the binary, the database and the config folder back as they were
// before the update. The server must not be running.
export async function restoreBackup({
  binary,
  database,
  configDir,
}: Backup): Promise<void> {
  const folder = backupFolder(database);
  const restored = (path: string): string => `${path}.restored`;
  const undone = `${configDir}.undone`;

  await rm(restored(configDir), { recursive: true, force: true });
  await copyFile(join(folder, "server.db"), restored(database));
  await cp(join(folder, "config"), restored(configDir), { recursive: true });
  await copyFile(join(folder, "pipoca"), restored(binary));

  await rm(`${database}-wal`, { force: true });
  await rm(`${database}-shm`, { force: true });
  await rename(restored(database), database);
  await rm(undone, { recursive: true, force: true });
  await rename(configDir, undone);
  await rename(restored(configDir), configDir);
  await rename(restored(binary), binary);
  await rm(undone, { recursive: true, force: true });
  await rm(folder, { recursive: true, force: true });
}

async function moved(from: string, to: string): Promise<void> {
  if (existsSync(from)) {
    await rename(from, to);
  }
}

function backupFolder(database: string): string {
  return join(dirname(database), "update-backup");
}

// The checksum of the release's file. The signature names the version, so an
// older release can't pass for a new one.
async function signedSum(
  release: string,
  file: string,
  version: string,
  publicKey: string,
): Promise<string> {
  const sums = await fetched(`${release}/SHA256SUMS`);
  const signature = await fetched(`${release}/SHA256SUMS.sig`);
  const content = new Uint8Array(await sums.arrayBuffer());

  const comment = signedComment(content, await signature.text(), publicKey);

  if (comment?.split("\t").includes(`version:${version}`) !== true) {
    throw new UpdateFailed(`Pipoca's key didn't sign release ${version}.`);
  }

  const sum = new TextDecoder()
    .decode(content)
    .split("\n")
    .map((line) => line.trim().split(/\s+\*?/))
    .find(([, name]) => name === file)?.[0];

  if (sum === undefined) {
    throw new UpdateFailed(`Release ${version} has no ${file}.`);
  }

  return sum;
}

async function fetched(url: string): Promise<Response> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(downloadMs),
  });

  if (!response.ok) {
    throw new UpdateFailed(`${url} answered ${String(response.status)}.`);
  }

  return response;
}

// Its SHA-256, once it is all on disk.
async function download(url: string, path: string): Promise<string> {
  const body: AsyncIterable<Uint8Array> | null = (await fetched(url)).body;
  const hash = createHash("sha256");

  await rm(path, { force: true });

  const writer = Bun.file(path).writer();

  try {
    for await (const chunk of body ?? []) {
      hash.update(chunk);
      await writer.write(chunk);
    }
  } finally {
    await writer.end();
  }

  return hash.digest("hex");
}

// A binary for another system or a broken one shouldn't replace one that
// works.
async function checkRuns(binary: string, version: string): Promise<void> {
  const run = Bun.spawn([binary, "--version"], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: 60_000,
  });

  const said = (await new Response(run.stdout).text()).trim();

  if ((await run.exited) !== 0 || said !== version) {
    throw new UpdateFailed(`Pipoca ${version} doesn't run on this machine.`);
  }
}

// A copy that is whole while the server goes on writing.
function copyDatabase(from: string, to: string): void {
  const database = new DatabaseSync(from);

  try {
    database.prepare("vacuum into ?").run(to);
  } finally {
    database.close();
  }
}
