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
  read: (clone: Clone) => Promise<T> | T,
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

const maxText = 1_000_000;

// Characters that take no space or turn text around, so what a person reads
// isn't what Pi reads.
const invisible =
  /[\0\uFEFF\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\u{E0000}-\u{E007F}]/gu;

// A file as a page shows it before someone takes it.
export function shownText(content: Buffer): string {
  return (
    readable(content) ??
    `Not shown: ${String(content.length)} bytes, SHA-256 ${filesHash(new Map([["", content]]))}`
  );
}

// The text of a file with what is invisible spelled out, or undefined for one
// that isn't text or is too long to read.
export function readable(content: Buffer): string | undefined {
  return content.length > maxText
    ? undefined
    : textIn(content)?.replace(
        invisible,
        (char) =>
          `[U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}]`,
      );
}

// Text that could tell Pi what to do without anyone having read it.
export function tooLongToRead(content: Buffer): boolean {
  return content.length > maxText && textIn(content) !== undefined;
}

function textIn(content: Buffer): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      content,
    );
  } catch {
    return undefined;
  }
}
