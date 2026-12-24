import type { FileChange, RepositorySource } from "@pipoca/protocol";
import {
  type Clone,
  type CloneOptions,
  latestCommit,
  withClone,
} from "./fetch";

type Files = ReadonlyMap<string, Buffer>;

// The repository moved on after the person looked at its changes.
export class RepositoryChanged extends Error {}

// What reads the repository now, or undefined while it is at the commit
// something came from, which asks the host without a clone.
export async function readNewer<T>(
  source: RepositorySource,
  read: (clone: Clone) => T,
  options: CloneOptions = {},
): Promise<T | undefined> {
  return (await latestCommit(source.url, options)) === source.commit
    ? undefined
    : withClone(source.url, read, options);
}

// Reads the repository only at the commit the person looked at.
export async function readAt<T>(
  source: Pick<RepositorySource, "url">,
  commit: string,
  read: (clone: Clone) => Promise<T> | T,
  options: CloneOptions = {},
): Promise<T> {
  return withClone(
    source.url,
    async (clone) => {
      if (clone.commit !== commit) {
        throw new RepositoryChanged();
      }

      return read(clone);
    },
    options,
  );
}

export function filesHash(files: Files): string {
  const hash = new Bun.CryptoHasher("sha256");

  for (const path of [...files.keys()].sort()) {
    const content = files.get(path) ?? Buffer.alloc(0);
    hash.update(`${path}\0${String(content.length)}\0`).update(content);
  }

  return hash.digest("hex");
}

export function changedFiles(
  before: Files,
  after: Files,
): readonly FileChange[] {
  return [...new Set([...before.keys(), ...after.keys()])]
    .sort()
    .flatMap((path) => {
      const [was, is] = [before.get(path), after.get(path)];

      return was !== undefined && is?.equals(was) === true
        ? []
        : [
            {
              path,
              before: was === undefined ? null : shownText(was),
              after: is === undefined ? null : shownText(is),
            },
          ];
    });
}

const maxText = 200_000;

// A file as a page shows it before someone takes it.
export function shownText(content: Buffer): string {
  return content.length > maxText || content.includes(0)
    ? `Not shown: ${String(content.length)} bytes, SHA-256 ${filesHash(new Map([["", content]]))}`
    : content.toString("utf8");
}
