import { execFile } from "node:child_process";
import {
  copyFile,
  mkdtemp,
  rm,
  stat as fileStat,
  utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { parseDiff } from "./diff";
import type { ChangedFile, Changes } from "./report";

const run = promisify(execFile);

const patchLimit = 256 * 1024;

const readLimit = 16 * 1024 * 1024;

const outputLimit = 64 * 1024 * 1024;

// The cap the files live event uses (ADR 0006), so a large change set doesn't
// put megabytes on the live queue after every turn.
const fileLimit = 5000;

const emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

// Diffs the working tree through a throwaway copy of the index with every new
// file marked intent-to-add, so new files show up in the patch without
// touching the user's own index or writing their contents to the object
// store. Submodules show only a moved commit, as in a staged diff. A patch over
// the cap leaves out its largest files.
export async function workspaceChanges(
  cwd: string,
  base: string | null,
): Promise<Changes | undefined> {
  const index = await git(cwd, {}, "rev-parse", "--git-path", "index").catch(
    () => undefined,
  );

  if (index === undefined) {
    return undefined;
  }

  const scratch = await mkdtemp(join(tmpdir(), "pipoca-changes-"));
  const env = { GIT_INDEX_FILE: join(scratch, "index") };

  try {
    await copyIndex(resolve(cwd, index), env.GIT_INDEX_FILE).catch(
      () => undefined,
    );

    await git(cwd, { env }, "add", "--all", "--intent-to-add");

    const against =
      base ??
      (await git(
        cwd,
        { env },
        "rev-parse",
        "--verify",
        "--quiet",
        "HEAD",
      ).catch(() => emptyTree));

    const diff = [
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--ignore-submodules=dirty",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      against,
    ];

    const names = await git(cwd, { env }, ...diff, "--name-status", "-z");

    const stat = await git(
      cwd,
      { env },
      ...diff,
      `--stat-count=${String(fileLimit)}`,
    );

    const patch = await git(
      cwd,
      { env, maxBuffer: readLimit },
      ...diff,
      "--binary",
    ).then(filePatches, (error: unknown) => {
      if (
        (error as { code?: unknown }).code ===
        "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
      ) {
        // The last file was cut short.
        return filePatches((error as { stdout?: string }).stdout ?? "").slice(
          0,
          -1,
        );
      }

      throw error;
    });

    const files = parseNameStatus(names);
    const sent = withinLimit(patch);
    const paths = new Set(sent.map(({ path }) => path));

    const lines = files.every(({ path }) => paths.has(path))
      ? undefined
      : parseNumstat(await git(cwd, { env }, ...diff, "--numstat", "-z"));

    return {
      files: files.slice(0, fileLimit).map((file) => {
        const changed = paths.has(file.path)
          ? undefined
          : lines?.get(file.path);

        return changed ? { ...file, lines: changed } : file;
      }),
      fileCount: files.length,
      stat,
      patch: sent.map(({ text }) => text).join("\n"),
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

interface FilePatch {
  readonly path: string;
  readonly text: string;
}

function filePatches(patch: string): readonly FilePatch[] {
  return patch
    .split(/\n(?=diff --git )/)
    .filter((text) => text !== "")
    .map((text) => ({ path: patchPath(text), text }));
}

// Its header is all that parsing needs to find the path.
function patchPath(text: string): string {
  const lines = text.indexOf("\n@@ ");
  const header = lines === -1 ? text.slice(0, 16 * 1024) : text.slice(0, lines);

  return parseDiff(header)[0]?.path ?? "";
}

// As many files as fit, so one large file doesn't hide the others.
function withinLimit(patches: readonly FilePatch[]): readonly FilePatch[] {
  const sizes = new Map(
    patches.map((patch) => [patch, Buffer.byteLength(patch.text)]),
  );

  const size = (patch: FilePatch): number => sizes.get(patch) ?? 0;
  const sent = new Set<FilePatch>();
  let total = 0;

  for (const patch of patches.toSorted((a, b) => size(a) - size(b))) {
    total += size(patch) + 1;

    if (total > patchLimit) {
      break;
    }

    sent.add(patch);
  }

  return patches.filter((patch) => sent.has(patch));
}

// Each file is "added<tab>removed<tab>path", and a renamed one leaves the path
// empty and gives the old and new ones next. A binary one has "-" for both.
function parseNumstat(
  output: string,
): ReadonlyMap<string, NonNullable<ChangedFile["lines"]>> {
  const fields = output.split("\0");
  const files = new Map<string, NonNullable<ChangedFile["lines"]>>();

  for (let i = 0; i < fields.length;) {
    const [added = "", removed = "", path = ""] = (fields[i] ?? "").split("\t");
    const renamed = path === "" && added !== "";

    if (added !== "" && added !== "-") {
      files.set(renamed ? (fields[i + 2] ?? "") : path, {
        added: Number(added),
        removed: Number(removed),
      });
    }

    i += renamed ? 3 : 1;
  }

  return files;
}

function parseNameStatus(output: string): Changes["files"] {
  const fields = output.split("\0").filter((field) => field !== "");
  const files: { status: string; path: string }[] = [];

  for (let i = 0; i < fields.length;) {
    const status = fields[i] ?? "";
    const renamed = status.startsWith("R") || status.startsWith("C");
    const path = fields[i + (renamed ? 2 : 1)] ?? "";
    files.push({ status: status.slice(0, 1), path });
    i += renamed ? 3 : 2;
  }

  return files;
}

async function git(
  cwd: string,
  options: {
    readonly env?: Readonly<Record<string, string>>;
    readonly maxBuffer?: number;
  },
  ...args: string[]
): Promise<string> {
  const { stdout } = await run("git", args, {
    cwd,
    env: { ...process.env, ...options.env },
    maxBuffer: options.maxBuffer ?? outputLimit,
  });

  return stdout.trimEnd();
}

// Git rereads a file that changed as late as its index did, so the copy keeps
// the index's time. Otherwise a quick edit of the same size is missed.
async function copyIndex(from: string, to: string): Promise<void> {
  const { atime, mtime } = await fileStat(from);

  await copyFile(from, to);
  await utimes(to, atime, mtime);
}
