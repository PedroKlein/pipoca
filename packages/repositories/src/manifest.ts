import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, normalize, sep } from "node:path";
import type { ManifestEntry } from "@pipoca/protocol";

// A repository, or what it holds, that the server won't take.
export class InvalidRepository extends Error {}

// A Profile can name the one it builds on, by its path, and the repository it
// was first taken from (ADR 0091).
export interface ListedEntry extends ManifestEntry {
  readonly buildsOn?: string;
  readonly from?: string;
}

// The file at a repository's root that lists what it shares (ADR 0063).
export const manifestFile = "pipoca.json";

const maxManifestBytes = 256 * 1024;
export const maxEntries = 100;

// Whether a clone has a pipoca.json at its root.
export function manifestFound(dir: string): boolean {
  return (
    lstatSync(join(dir, manifestFile), { throwIfNoEntry: false }) !== undefined
  );
}

// What a clone's pipoca.json lists of one kind, or nothing without one.
export function listedIn(
  dir: string,
  kind: "profiles" | "templates",
): readonly ListedEntry[] {
  const listed = entriesIn(dir, kind).map((entry) => {
    const { name, path, buildsOn, from } = entry;

    if (
      typeof name !== "string" ||
      name.trim() === "" ||
      typeof path !== "string"
    ) {
      throw new InvalidRepository(
        `each entry of ${kind} in ${manifestFile} needs a name and a path`,
      );
    }

    return {
      name: name.trim(),
      path: insidePath(path),
      ...(typeof buildsOn === "string" && { buildsOn: insidePath(buildsOn) }),
      ...(typeof from === "string" && { from }),
    };
  });

  if (new Set(listed.map(({ path }) => path)).size < listed.length) {
    throw new InvalidRepository(
      `${kind} in ${manifestFile} lists the same path twice`,
    );
  }

  return listed;
}

// A plugin pipoca.json lists: a folder of the repository, or a repository of
// its own, or a folder of that one (ADR 0091).
export type ListedPlugin =
  | { readonly path: string; readonly url: null }
  | { readonly path: string | null; readonly url: string };

export function pluginsIn(dir: string): readonly ListedPlugin[] {
  const listed = entriesIn(dir, "plugins").map(
    ({ path, url }): ListedPlugin => {
      const folder = typeof path === "string" ? insidePath(path) : null;

      if (typeof url === "string") {
        return { path: folder, url: url.trim() };
      }

      if (folder !== null) {
        return { path: folder, url: null };
      }

      throw new InvalidRepository(
        `each entry of plugins in ${manifestFile} needs a path or a url`,
      );
    },
  );

  if (
    new Set(listed.map((each) => JSON.stringify(each))).size < listed.length
  ) {
    throw new InvalidRepository(
      `plugins in ${manifestFile} lists the same one twice`,
    );
  }

  return listed;
}

// Something of a plugin's that pipoca.json lists, which only that plugin can
// read (ADR 0091).
export interface ListedItem extends ManifestEntry {
  readonly plugin: string;
}

export function itemsIn(dir: string): readonly ListedItem[] {
  const listed = entriesIn(dir, "items").map(({ plugin, name, path }) => {
    if (
      typeof plugin !== "string" ||
      typeof name !== "string" ||
      name.trim() === "" ||
      typeof path !== "string"
    ) {
      throw new InvalidRepository(
        `each entry of items in ${manifestFile} needs a plugin, a name and a path`,
      );
    }

    return { plugin, name: name.trim(), path: insidePath(path) };
  });

  if (new Set(listed.map(({ path }) => path)).size < listed.length) {
    throw new InvalidRepository(
      `items in ${manifestFile} lists the same path twice`,
    );
  }

  return listed;
}

export function entriesIn(
  dir: string,
  kind: string,
): readonly Readonly<Record<string, unknown>>[] {
  if (!manifestFound(dir)) {
    return [];
  }

  const entries = manifestIn(dir)[kind] ?? [];

  if (!Array.isArray(entries) || !entries.every(isRecord)) {
    throw new InvalidRepository(
      `${kind} in ${manifestFile} must be a list of objects`,
    );
  }

  if (entries.length > maxEntries) {
    throw new InvalidRepository(
      `${kind} in ${manifestFile} lists more than ${String(maxEntries)}`,
    );
  }

  return entries;
}

export function manifestIn(dir: string): Readonly<Record<string, unknown>> {
  try {
    const manifest: unknown = JSON.parse(repositoryFile(dir, manifestFile));

    return isRecord(manifest) ? manifest : {};
  } catch (error) {
    throw error instanceof SyntaxError
      ? new InvalidRepository(`${manifestFile} is not JSON`)
      : error;
  }
}

// The entries of the manifest the paths name, each of which it must list.
export function picked(
  listed: readonly ListedEntry[],
  paths: readonly string[],
): readonly ListedEntry[] {
  return paths.map((path) => {
    const found = listed.find((each) => each.path === path);

    if (!found) {
      throw new InvalidRepository(`${manifestFile} doesn't list ${path}`);
    }

    return found;
  });
}

// The real path of a folder in the clone, which must stay inside it.
export function repositoryFolder(dir: string, path: string): string {
  const root = realpathSync(dir);
  const folder = join(root, insidePath(path));
  const info = lstatSync(folder, { throwIfNoEntry: false });

  if (
    info?.isDirectory() !== true ||
    !(realpathSync(folder) + sep).startsWith(root + sep)
  ) {
    throw new InvalidRepository(`${path} is not a folder in the repository`);
  }

  return folder;
}

// A small file in the clone, which must stay inside it.
export function repositoryFile(dir: string, path: string): string {
  const root = realpathSync(dir);
  const file = join(root, insidePath(path));
  const info = lstatSync(file, { throwIfNoEntry: false });

  if (
    info?.isFile() !== true ||
    info.size > maxManifestBytes ||
    !realpathSync(file).startsWith(root + sep)
  ) {
    throw new InvalidRepository(
      `${path} is not a small file in the repository`,
    );
  }

  return readFileSync(file, "utf8");
}

export function insidePath(path: string): string {
  const relative = normalize(path.trim()).replace(/\/+$/, "") || ".";

  if (
    isAbsolute(relative) ||
    relative
      .split(sep)
      .some((part) => part === ".." || part.toLowerCase() === ".git")
  ) {
    throw new InvalidRepository(
      `${path} must be a folder inside the repository`,
    );
  }

  return relative;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
