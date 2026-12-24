import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import {
  asked,
  type CloneOptions,
  git,
  latestCommit,
  LoginNeeded,
  refOf,
  trusted,
} from "./fetch";
import { InvalidRepository, manifestFile } from "./manifest";

type Files = ReadonlyMap<string, Buffer>;

// A repository to write to, at its newest commit.
export interface Target {
  // Its files, or undefined while it has none.
  readonly dir: string | undefined;
  readonly commit: string | null;
  // Makes the folders and the pipoca.json hold these files, and nothing else
  // in the folders, and pushes that as one commit, which it answers with.
  readonly send: (
    folders: readonly string[],
    files: Files,
    message: string,
  ) => Promise<string>;
}

// Works on the branch after #, or the default one.
export async function withTarget<T>(
  url: string,
  options: CloneOptions,
  work: (target: Target) => Promise<T> | T,
): Promise<T> {
  const { repository, ref } = refOf(trusted(url, false));
  const dir = await mkdtemp(join(tmpdir(), "pipoca-export-"));

  try {
    return await asked(options, async (settings, env) => {
      const listed = await git(
        [...settings, "ls-remote", "--symref", "--", repository],
        dir,
        env,
      );

      const { branch, commit } = branchIn(listed, ref);

      await git(["init", "-q"], dir, env);

      // What the repository says of its files can't change what is written.
      await mkdir(join(dir, ".git/info"), { recursive: true });

      await writeFile(
        join(dir, ".git/info/attributes"),
        "* -text -ident -filter -working-tree-encoding\n",
      );

      if (commit !== null) {
        await git(
          [
            ...settings,
            "fetch",
            "-q",
            "--depth",
            "1",
            "--",
            repository,
            commit,
          ],
          dir,
          env,
        );

        await git(["checkout", "-q", "FETCH_HEAD"], dir, env);
      }

      return work({
        dir: commit === null ? undefined : dir,
        commit,
        send: async (folders, files, message) => {
          await written(dir, folders, files);

          await git(
            [
              "-c",
              "core.fileMode=false",
              "add",
              "-Af",
              "--",
              ...folders,
              manifestFile,
            ],
            dir,
            env,
          );

          await git(
            [
              "-c",
              "user.name=Pipoca",
              "-c",
              "user.email=pipoca@localhost",
              "-c",
              "commit.gpgSign=false",
              "commit",
              "-q",
              "--no-verify",
              "-m",
              message,
            ],
            dir,
            env,
          );

          await git(
            [...settings, "push", "-q", "--", repository, `HEAD:${branch}`],
            dir,
            env,
          ).catch(() => {
            throw new InvalidRepository(
              `The repository didn’t take the commit. It may have changed just now, or you may not be allowed to push to ${branch.replace("refs/heads/", "")}.`,
            );
          });

          return (await git(["rev-parse", "HEAD"], dir, env)).trim();
        },
      });
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Whether someone without any login can read the repository, or null when the
// host didn't say.
export async function anyoneCanRead(url: string): Promise<boolean | null> {
  try {
    await latestCommit(url, { anonymous: true });

    return true;
  } catch (error) {
    return error instanceof LoginNeeded ? false : null;
  }
}

// The files under the folders and the pipoca.json as the repository has them.
export function filesUnder(dir: string, folders: readonly string[]): Files {
  const files = new Map<string, Buffer>();

  const add = (path: string): void => {
    const info = lstatSync(join(dir, path), { throwIfNoEntry: false });

    if (info?.isDirectory() === true) {
      for (const name of readdirSync(join(dir, path))) {
        add(join(path, name));
      }
    } else if (info?.isSymbolicLink() === true) {
      files.set(path, Buffer.from(`Link to ${readlinkSync(join(dir, path))}`));
    } else if (info !== undefined) {
      files.set(path, readFileSync(join(dir, path)));
    }
  };

  for (const path of [...folders, manifestFile]) {
    refuseLinkedParents(dir, path);
    add(path);
  }

  return files;
}

async function written(
  dir: string,
  folders: readonly string[],
  files: Files,
): Promise<void> {
  for (const path of [...folders, manifestFile]) {
    refuseLinkedParents(dir, path);
    await rm(join(dir, path), { recursive: true, force: true });
  }

  for (const [path, content] of files) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
}

// A folder that is a link would take what is written out of the repository.
function refuseLinkedParents(dir: string, path: string): void {
  for (let at = dirname(join(dir, path)); at !== dir; at = dirname(at)) {
    const info = lstatSync(at, { throwIfNoEntry: false });

    if (info !== undefined && !info.isDirectory()) {
      throw new InvalidRepository(
        `${relative(dir, at)} in the repository is a ${info.isSymbolicLink() ? "link" : "file"}, so nothing is written there.`,
      );
    }
  }
}

// The branch to write to and its newest commit, from what git ls-remote
// lists: the default one, or main in a repository without any commit.
function branchIn(
  listed: string,
  ref: string,
): { readonly branch: string; readonly commit: string | null } {
  const lines = listed.split("\n").map((line) => line.split("\t"));

  const commitOf = (name: string): string | null =>
    lines.find(
      ([of, is]) => is === name && of?.startsWith("ref: ") !== true,
    )?.[0] ?? null;

  if (ref !== "HEAD") {
    const branch = `refs/heads/${ref.replace(/^refs\/heads\//, "")}`;
    const commit = commitOf(branch);

    if (commit === null) {
      throw new InvalidRepository(`The repository has no branch ${ref}.`);
    }

    return { branch, commit };
  }

  const branch =
    lines
      .find(
        ([of, is]) => is === "HEAD" && of?.startsWith("ref: ") === true,
      )?.[0]
      ?.slice("ref: ".length) ?? "refs/heads/main";

  return { branch, commit: commitOf(branch) };
}
