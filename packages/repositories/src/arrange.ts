import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  entriesIn,
  insidePath,
  InvalidRepository,
  manifestFile,
  manifestFound,
  manifestIn,
  maxEntries,
  repositoryFile,
} from "./manifest";

type Entry = Readonly<Record<string, unknown>>;

const kinds = ["profiles", "plugins", "items"] as const;

// Something an export puts in a repository (ADR 0091).
export interface Shared {
  readonly kind: (typeof kinds)[number];
  readonly name: string;
  // Its entry's id, which stays when it gets another name.
  readonly id?: string;
  // The folder it gets when the repository doesn't list it yet, or undefined
  // for one that is only an address.
  readonly folder: string | undefined;
  // Whether an entry without a known id is an earlier export of it.
  readonly is: (entry: Entry) => boolean;
}

export interface Arrangement {
  // Where each goes, in the order given.
  readonly paths: readonly (string | undefined)[];
  // The pipoca.json with these entries, one for each in the same order, and
  // all it held besides.
  readonly manifest: (entries: readonly Entry[]) => Buffer;
  // Where the repository has something that isn't exported now.
  readonly pathOf: (other: Shared) => string | undefined;
}

// Finds a place for each in the repository: where an earlier export put it,
// or a folder nothing uses.
export function arranged(
  dir: string | undefined,
  shared: readonly Shared[],
  // The ids of everything the person could export.
  ids: ReadonlySet<string>,
): Arrangement {
  const found = dir !== undefined && manifestFound(dir);
  const manifest = found ? manifestIn(dir) : {};

  const listed = new Map(
    kinds.map((kind) => [kind, found ? entriesIn(dir, kind) : []]),
  );

  const taken = [
    ...[...listed.values()].flat(),
    ...(found ? entriesIn(dir, "templates") : []),
  ].flatMap(({ path, url }) =>
    typeof path === "string" && url === undefined ? [insidePath(path)] : [],
  );

  const replaced = new Set<Entry>();

  const entryOf = ({ kind, id, is }: Shared): Entry | undefined => {
    const entries = (listed.get(kind) ?? []).filter(
      (each) => !replaced.has(each),
    );

    return (
      entries.find((each) => id !== undefined && each["id"] === id) ??
      entries.find(
        (each) =>
          is(each) && !(typeof each["id"] === "string" && ids.has(each["id"])),
      )
    );
  };

  const places = shared.map((each) => {
    const { kind, name, folder } = each;
    const entry = entryOf(each);

    if (entry !== undefined) {
      replaced.add(entry);
    }

    if (folder === undefined) {
      return { kind, entry, path: undefined };
    }

    if (typeof entry?.["path"] !== "string") {
      const path = freeFolder(dir, folder, taken);
      taken.push(path);

      return { kind, entry, path };
    }

    const path = insidePath(entry["path"]);

    if (
      path === "." ||
      taken.filter((other) => overlap(other, path)).length > 1
    ) {
      throw new InvalidRepository(
        `The repository keeps ${name} in a folder with other things. Give it a folder of its own there first.`,
      );
    }

    return { kind, entry, path };
  });

  return {
    paths: places.map(({ path }) => path),
    pathOf: (other) => {
      const path = entryOf(other)?.["path"];

      return typeof path === "string" ? insidePath(path) : undefined;
    },
    manifest: (entries) => {
      const next = { ...manifest };

      for (const kind of kinds) {
        const before = listed.get(kind) ?? [];

        const changed = new Map(
          places.flatMap((place, at) =>
            place.kind === kind && place.entry !== undefined
              ? [[place.entry, { ...place.entry, ...entries[at] }] as const]
              : [],
          ),
        );

        const all = [
          ...before.map((each) => changed.get(each) ?? each),
          ...entries.filter(
            (_entry, at) =>
              places[at]?.kind === kind && places[at].entry === undefined,
          ),
        ];

        if (all.length > maxEntries) {
          throw new InvalidRepository(
            `A setup lists at most ${String(maxEntries)} ${kind}.`,
          );
        }

        if (all.length > 0) {
          next[kind] = all;
        }
      }

      return found && Bun.deepEquals(next, manifest)
        ? Buffer.from(repositoryFile(dir, manifestFile))
        : Buffer.from(`${JSON.stringify(next, null, 2)}\n`);
    },
  };
}

function freeFolder(
  dir: string | undefined,
  wanted: string,
  taken: readonly string[],
): string {
  let path = wanted;

  for (
    let next = 2;
    taken.some((each) => overlap(each, path)) ||
    (dir !== undefined && existsSync(join(dir, path)));
    next += 1
  ) {
    path = `${wanted}-${String(next)}`;
  }

  return path;
}

function overlap(one: string, other: string): boolean {
  return `${one}/`.startsWith(`${other}/`) || `${other}/`.startsWith(`${one}/`);
}
