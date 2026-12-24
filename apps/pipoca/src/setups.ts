import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { ArchiveTooBig, unzipped } from "@pipoca/protocol";
import {
  type Clone,
  type CloneOptions,
  InvalidRepository,
  readAt,
  withClone,
} from "@pipoca/repositories";
import { contentsOf } from "./installed";

const scheme = "upload:";
const keptMs = 60 * 60_000;
export const maxSetupFiles = 5_000;
export const maxSetupBytes = 20 * 1024 * 1024;

export interface Setups {
  // Keeps the last export a person chose for an hour, for them alone, and
  // gives the address to read it by.
  readonly keep: (person: string, archive: Uint8Array) => Promise<string>;
  // Works on what is at the address, only at the commit when one is given.
  readonly open: <T>(
    source: {
      readonly url: string;
      readonly commit?: string;
      readonly person: string;
    },
    options: () => Promise<CloneOptions>,
    work: (clone: Clone) => Promise<T> | T,
  ) => Promise<T>;
  // An installed plugin's files, without what the server keeps there.
  readonly pluginFiles: (id: string) => Promise<ReadonlyMap<string, Buffer>>;
}

export function isUpload(url: string): boolean {
  return url.startsWith(scheme);
}

// Setups to look at and import from: git repositories, and exports someone
// uploads (ADR 0091).
export function setups(
  now: () => number,
  pluginsFolder: string | undefined,
): Setups {
  const kept = new Map<
    string,
    {
      readonly url: string;
      readonly archive: Uint8Array;
      readonly until: number;
    }
  >();

  const tidy = (): void => {
    for (const [person, { until }] of kept) {
      if (until <= now()) {
        kept.delete(person);
      }
    }
  };

  return {
    keep: async (person, archive) => {
      if (archive.byteLength > maxSetupBytes) {
        throw new InvalidRepository("A setup can't be over 20 MB.");
      }

      await filesOf(archive);

      const hash = new Bun.CryptoHasher("sha256").update(archive).digest("hex");
      const url = `${scheme}${hash}`;

      tidy();
      kept.set(person, { url, archive, until: now() + keptMs });

      return url;
    },
    open: async ({ url, commit, person }, options, work) => {
      if (!isUpload(url)) {
        const clone = await options();

        return commit === undefined
          ? withClone(url, work, clone)
          : readAt({ url }, commit, work, clone);
      }

      tidy();
      const found = kept.get(person);

      if (found?.url !== url) {
        throw new InvalidRepository(
          "The server no longer has that file. Choose it again.",
        );
      }

      return unpacked(found.archive, async (dir) =>
        work({ dir, commit: url.slice(scheme.length) }),
      );
    },
    pluginFiles: async (id) =>
      pluginsFolder === undefined
        ? new Map()
        : contentsOf(join(pluginsFolder, id)),
  };
}

async function unpacked<T>(
  archive: Uint8Array,
  work: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "pipoca-setup-"));

  try {
    for (const [path, file] of await filesOf(archive)) {
      const to = join(dir, path);

      await mkdir(dirname(to), { recursive: true });
      await writeFile(to, await file.bytes());
    }

    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Only its files, so no links, each inside the folder it unpacks to.
async function filesOf(
  archive: Uint8Array,
): Promise<ReadonlyMap<string, File>> {
  const files = await unzipped(archive)
    .then(async (tar) => new Bun.Archive(tar).files())
    .catch((error: unknown) => {
      throw new InvalidRepository(
        error instanceof ArchiveTooBig
          ? error.message
          : "That file isn't a setup's .tar.gz.",
      );
    });

  if (files.size > maxSetupFiles) {
    throw new InvalidRepository(
      `That file holds more than ${String(maxSetupFiles)} files.`,
    );
  }

  const paths = new Set([...files.keys()].map((path) => normalize(path)));

  for (const path of paths) {
    const parts = path.split("/");

    if (
      path.endsWith("/") ||
      path === "." ||
      path.startsWith("/") ||
      parts.includes("..") ||
      parts.some(
        (_part, at) => at > 0 && paths.has(parts.slice(0, at).join("/")),
      )
    ) {
      throw new InvalidRepository("That file holds paths that can't be files.");
    }
  }

  return files;
}
