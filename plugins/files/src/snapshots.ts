import { execFile } from "node:child_process";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import type { Checkout, SessionContext } from "@pipoca/plugins";
import type { files } from "../plugin";
import { looseFiles, type SnapshotChange, shownChanges } from "./files";

const exec = promisify(execFile);

// The ref a snapshot's commit travels under, in its bundle and after.
const ref = "refs/pipoca/snapshot";

type Context = Pick<
  SessionContext<typeof files>,
  "api" | "blobs" | "config" | "folder" | "log"
>;

interface Saved {
  readonly checkout: string;
  readonly hash: string;
  readonly size: number;
  readonly changes: readonly SnapshotChange[];
  readonly changed: number;
}

const changeOf: Readonly<Record<string, SnapshotChange["change"]>> = {
  A: "new",
  D: "deleted",
};

// On a pod that loses its disk when it exits, each checkout's unfinished
// work, its commits no remote has and its changed and new files that
// .gitignore doesn't exclude, is kept on the server as a git bundle of one
// commit. The next pod's clone has none of it, so it gets the bundle back
// (ADR 0078). What lies beside the checkouts, or everything when there are
// none, is kept as an archive, since git wouldn't take a repository Pi cloned
// there.
export function snapshots(s: Context): {
  readonly save: (cwd: string, checkouts: readonly Checkout[]) => void;
  readonly restore: (cwd: string, checkouts: readonly Checkout[]) => void;
  readonly restored: () => Promise<void>;
  readonly flush: () => Promise<void>;
} {
  let saving = Promise.resolve();
  let restoring = Promise.resolve();
  let queued = false;

  const failed =
    (what: string) =>
    (error: unknown): undefined => {
      s.log(what, {
        error: error instanceof Error ? error.message : String(error),
      });
    };

  const git = async (
    path: string,
    args: readonly string[],
    env: Readonly<Record<string, string>> = {},
  ): Promise<string> =>
    (
      await exec("git", ["-C", path, ...args], {
        env: { ...process.env, ...env },
        maxBuffer: 16 * 1024 * 1024,
      })
    ).stdout.trim();

  const tar = async (args: readonly string[]): Promise<string> =>
    (await exec("tar", [...args], { maxBuffer: 64 * 1024 * 1024 })).stdout;

  const keyOf = (cwd: string, checkout: Checkout): string =>
    relative(cwd, checkout.path) || ".";

  // A commit of the working tree on top of HEAD, with the files it changes,
  // or undefined when there's nothing a remote doesn't have.
  const snapshotCommit = async (
    path: string,
  ): Promise<
    | { readonly commit: string; readonly changes: readonly SnapshotChange[] }
    | undefined
  > => {
    const index = join(s.folder, "snapshot.index");
    const env = { GIT_INDEX_FILE: index };

    await mkdir(s.folder, { recursive: true });
    await rm(index, { force: true });
    await git(path, ["read-tree", "HEAD"], env);
    await git(path, ["add", "--all"], env);
    const tree = await git(path, ["write-tree"], env);
    await rm(index, { force: true });

    const changed = tree !== (await git(path, ["rev-parse", "HEAD^{tree}"]));

    const unpushed =
      (await git(path, ["rev-list", "-1", "HEAD", "--not", "--remotes"])) !==
      "";

    if (!changed && !unpushed) {
      return undefined;
    }

    const changes = (
      await git(path, [
        "-c",
        "core.quotePath=false",
        "diff-tree",
        "-r",
        "--name-status",
        "HEAD",
        tree,
      ])
    )
      .split("\n")
      .filter(Boolean)
      .map((line): SnapshotChange => {
        const [status = "", ...name] = line.split("\t");

        return {
          path: name.join("\t"),
          change: changeOf[status.charAt(0)] ?? "changed",
        };
      });

    const commit = await git(
      path,
      ["commit-tree", tree, "-p", "HEAD", "-m", "snapshot"],
      {
        GIT_AUTHOR_NAME: "Pipoca",
        GIT_AUTHOR_EMAIL: "pipoca@localhost",
        GIT_COMMITTER_NAME: "Pipoca",
        GIT_COMMITTER_EMAIL: "pipoca@localhost",
      },
    );

    return { commit, changes };
  };

  const looseIn = async (
    cwd: string,
    checkouts: readonly Checkout[],
  ): Promise<readonly string[]> => {
    const own = new Set(checkouts.map((each) => keyOf(cwd, each)));

    return own.has(".")
      ? []
      : (await readdir(cwd)).filter((name) => !own.has(name)).sort();
  };

  // Packs the named files and folders of cwd, and answers with the files in
  // them.
  const archiveOf = async (
    archive: string,
    cwd: string,
    names: readonly string[],
  ): Promise<readonly string[]> => {
    await mkdir(s.folder, { recursive: true });
    await rm(archive, { force: true });

    // Tar packs the rest when it can't read a file, or one changed meanwhile,
    // such as a log a server goes on writing.
    await tar([
      "-czf",
      archive,
      "--exclude=node_modules",
      "-C",
      cwd,
      ...names.map((name) => `./${name}`),
    ]).catch(failed("some files beside the repositories not packed"));

    return (await tar(["-tzf", archive]))
      .split("\n")
      .map((path) => path.replace(/^\.\//, ""))
      .filter(
        (path) =>
          path !== "" && !path.endsWith("/") && !/(^|\/)\.git\//.test(path),
      );
  };

  const saveAll = async (
    cwd: string,
    checkouts: readonly Checkout[],
  ): Promise<void> => {
    queued = false;
    const limit = s.config.snapshots.maxBytes;
    const saved: Saved[] = [];
    const skipped: { checkout: string; size: number }[] = [];

    const keep = async (
      checkout: string,
      file: string,
      changes: readonly SnapshotChange[],
    ): Promise<void> => {
      const { size } = await stat(file);

      if (size > limit) {
        skipped.push({ checkout, size });

        return;
      }

      const { hash } = await s.blobs.upload(file);

      saved.push({
        checkout,
        hash,
        size,
        changes: changes.slice(0, shownChanges),
        changed: changes.length,
      });
    };

    for (const each of checkouts) {
      const checkout = keyOf(cwd, each);
      const made = await snapshotCommit(each.path);

      if (made === undefined) {
        continue;
      }

      const { commit, changes } = made;

      const bundle = join(s.folder, "snapshot.bundle");

      await git(each.path, ["update-ref", ref, commit]);

      await git(each.path, [
        "bundle",
        "create",
        bundle,
        ref,
        "--not",
        "--remotes",
      ]);

      await keep(checkout, bundle, changes);
    }

    const loose = await looseIn(cwd, checkouts);

    if (loose.length > 0) {
      const archive = join(s.folder, "snapshot.tar.gz");

      const files = await archiveOf(archive, cwd, loose).catch(
        failed("files beside the repositories not packed"),
      );

      if (files !== undefined) {
        await keep(
          looseFiles,
          archive,
          files.map((path) => ({ path, change: "new" })),
        );
      }
    }

    await s.api.put("session/snapshot", { checkouts: saved, skipped });

    s.log("unfinished work saved", {
      saved: saved.length,
      skipped: skipped.length,
    });
  };

  const download = async (checkout: string, file: string): Promise<void> => {
    const response = await s.api.raw(
      `session/snapshot/file?checkout=${encodeURIComponent(checkout)}`,
    );

    if (!response.ok) {
      throw new Error(`the server answered ${String(response.status)}`);
    }

    await writeFile(file, new Uint8Array(await response.arrayBuffer()));
  };

  const restoreOne = async (path: string, checkout: string): Promise<void> => {
    const bundle = join(s.folder, "snapshot.bundle");

    await download(checkout, bundle);
    await git(path, ["fetch", "--quiet", bundle, `${ref}:${ref}`]);
    // The branch takes the snapshot's commits, the working tree its files,
    // and the index stays at the branch, so new files stay untracked.
    await git(path, ["reset", "--quiet", "--hard", `${ref}^`]);
    await git(path, ["read-tree", "-u", "--reset", ref]);
    await git(path, ["reset", "--quiet"]);
  };

  const restoreLoose = async (cwd: string): Promise<void> => {
    const archive = join(s.folder, "snapshot.tar.gz");

    await mkdir(s.folder, { recursive: true });
    await download(looseFiles, archive);
    await tar(["-xzf", archive, "-C", cwd]);
  };

  const restored = async (
    checkout: string,
    restore: Promise<void>,
  ): Promise<void> => {
    try {
      await restore;
      s.log("unfinished work restored", { checkout });
    } catch (error) {
      s.log("unfinished work not restored", {
        checkout,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const restoreAll = async (
    cwd: string,
    checkouts: readonly Checkout[],
  ): Promise<void> => {
    const { checkouts: kept } = await s.api.get<{ checkouts: Saved[] }>(
      "session/snapshot",
    );

    for (const each of checkouts) {
      const checkout = keyOf(cwd, each);

      // A checkout that has work of its own kept it, so the snapshot is
      // older than what's there.
      if (
        !kept.some((one) => one.checkout === checkout) ||
        (await snapshotCommit(each.path)) !== undefined
      ) {
        continue;
      }

      await restored(checkout, restoreOne(each.path, checkout));
    }

    if (
      kept.some((one) => one.checkout === looseFiles) &&
      (await looseIn(cwd, checkouts)).length === 0
    ) {
      await restored(looseFiles, restoreLoose(cwd));
    }
  };

  return {
    save: (cwd, checkouts) => {
      if (queued) {
        return;
      }

      queued = true;

      saving = saving
        .then(async () => restoring)
        .then(async () => saveAll(cwd, checkouts))
        .catch(failed("unfinished work not saved"));
    },
    restore: (cwd, checkouts) => {
      restoring = restoreAll(cwd, checkouts).catch(
        failed("unfinished work not restored"),
      );
    },
    restored: async () => restoring,
    flush: async () => saving,
  };
}
