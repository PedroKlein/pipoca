import { basename, join } from "node:path";
import type { PluginHost } from "@pipoca/pluginhost";
import { type Profiles, type ReplacedKey, sharedFiles } from "@pipoca/profiles";
import {
  errorText,
  type Exportable,
  type ExportReview,
  type FileChange,
  type Log,
  type Owner,
  type PluginInfo,
} from "@pipoca/protocol";
import {
  arranged,
  changedFiles,
  filesHash,
  filesUnder,
  InvalidRepository,
  keysIn,
  manifestFile,
  type Shared,
  shownText,
  type Target,
} from "@pipoca/repositories";
import { maxSetupBytes, maxSetupFiles, type Setups } from "./setups";

type Files = ReadonlyMap<string, Buffer>;
type PathOf = (key: string) => string | undefined;

interface Thing extends Omit<Exportable, "files"> {
  readonly place: Shared;
  readonly replaced: readonly ReplacedKey[];
  // Its files, with the paths Profiles have in the setup.
  readonly files: (pathOf: PathOf) => Files;
  // Its entry in pipoca.json.
  readonly entry: (
    path: string | undefined,
    pathOf: PathOf,
  ) => Readonly<Record<string, unknown>>;
}

export interface Exported {
  // The folders that hold it, and nothing else.
  readonly folders: readonly string[];
  readonly files: Files;
  readonly names: readonly string[];
  readonly review: Omit<ExportReview, "repository">;
  readonly changes: FileChange[];
}

interface Who {
  readonly id: string;
  readonly admin: boolean;
  readonly team: boolean;
}

export interface Exports {
  readonly list: (who: Who) => Promise<Exportable[]>;
  // The picked ones as a setup, or as one more commit to the repository.
  readonly of: (
    who: Who,
    picks: readonly string[],
    target?: Pick<Target, "dir">,
  ) => Promise<Exported>;
}

// What people take out of the server to share or keep (ADR 0091).
export function setupExports({
  profiles,
  plugins,
  setups,
  log,
}: {
  readonly profiles: Profiles;
  readonly plugins: PluginHost;
  readonly setups: Setups;
  readonly log: Log;
}): Exports {
  const things = async (who: Who): Promise<readonly Thing[]> => {
    const owned = profiles.shareable(who.id, who.team);

    const keyOf = (id: string): string => `profiles/${id}`;

    const usesOf = (ids: readonly string[]): Exportable["uses"] =>
      ids.flatMap((id) => {
        const name = profiles.get(who.id, id)?.name;

        return name === undefined
          ? []
          : [
              {
                key: owned.some((each) => each.id === id) ? keyOf(id) : null,
                name,
              },
            ];
      });

    const fromProfiles = owned.map(
      ({ id, name, buildsOn, from, files: own }): Thing => {
        const { files, replaced } = sharedFiles(own);

        return {
          key: keyOf(id),
          kind: "profile",
          name,
          plugin: null,
          without: "",
          from,
          address: null,
          uses: usesOf(buildsOn === null ? [] : [buildsOn]),
          replaced,
          place: {
            kind: "profiles",
            name,
            folder: `profiles/${slug(name)}`,
            is: (entry) => entry["name"] === name,
          },
          files: () => files,
          entry: (path, pathOf) => {
            const under =
              buildsOn === null ? undefined : pathOf(keyOf(buildsOn));

            return {
              name,
              path,
              ...(under !== undefined && { buildsOn: under }),
              ...(from !== null && { from }),
            };
          },
        };
      },
    );

    const owner: Owner = who.team ? "team" : `person:${who.id}`;

    const fromItems = plugins.names.flatMap((plugin) => {
      const sharing = plugins.sharing(plugin);

      try {
        return (sharing?.list(owner) ?? []).map(
          ({ id, name, without = "", profiles: named = [] }): Thing => ({
            key: `items/${plugin}/${id}`,
            kind: "item",
            name,
            plugin,
            without,
            from: null,
            address: null,
            uses: usesOf(named),
            replaced: [],
            place: {
              kind: "items",
              name,
              folder: `${plugin}/${slug(name)}`,
              is: (entry) =>
                entry["plugin"] === plugin && entry["name"] === name,
            },
            files: (pathOf) =>
              new Map(
                Object.entries(
                  sharing?.export(owner, id, (profile) =>
                    pathOf(keyOf(profile)),
                  ) ?? {},
                ).map(([path, text]) => [path, Buffer.from(text)]),
              ),
            entry: (path) => ({ plugin, name, path }),
          }),
        );
      } catch (error) {
        log("nothing to export from a plugin", {
          plugin,
          error: errorText(error),
        });

        return [];
      }
    });

    const installed = who.admin
      ? plugins.list().filter(({ source }) => source === "installed")
      : [];

    const fromPlugins = await Promise.all(
      installed.map(async (info): Promise<Thing> => {
        const { id, title } = info;
        const address = addressOf(info);

        const files =
          address === undefined ? await setups.pluginFiles(id) : new Map();

        return {
          key: `plugins/${id}`,
          kind: "plugin",
          name: title,
          plugin: null,
          without: "",
          from: null,
          address: address === undefined ? null : address.url,
          uses: [],
          replaced: [],
          place: {
            kind: "plugins",
            name: title,
            folder: address === undefined ? `plugins/${id}` : undefined,
            is: ({ path, url }) =>
              address === undefined
                ? url === undefined &&
                  typeof path === "string" &&
                  basename(path) === id
                : typeof url === "string" &&
                  withoutRef(url) === withoutRef(address.url) &&
                  path === address.path,
          },
          files: () => files,
          entry: (path) => address ?? { path },
        };
      }),
    );

    return [...fromProfiles, ...fromItems, ...fromPlugins];
  };

  return {
    list: async (who) =>
      (await things(who)).map(
        ({ place: _place, replaced: _replaced, entry: _entry, ...thing }) => ({
          ...thing,
          files: shown(thing.files(() => undefined)),
        }),
      ),
    of: async (who, picks, target) => {
      const all = await things(who);

      const picked = picks.map((key) => {
        const thing = all.find((each) => each.key === key);

        if (thing === undefined) {
          throw new InvalidRepository(
            "Something you picked is no longer here. Load the page again.",
          );
        }

        return thing;
      });

      const { paths, manifest } = arranged(
        target?.dir,
        picked.map(({ place }) => place),
      );

      const places = new Map(picked.map(({ key }, at) => [key, paths[at]]));
      const pathOf: PathOf = (key) => places.get(key);

      const placed = picked.map((thing) => ({
        thing,
        path: pathOf(thing.key),
        files: thing.files(pathOf),
      }));

      const files = new Map([
        [
          manifestFile,
          manifest(placed.map(({ thing, path }) => thing.entry(path, pathOf))),
        ],
        ...placed.flatMap(({ path = "", files: own }) =>
          [...own].map(
            ([file, content]) => [join(path, file), content] as const,
          ),
        ),
      ]);

      refuseTooMuch(files);

      const folders = paths.filter((path) => path !== undefined);

      return {
        folders,
        files,
        names: picked.map(({ name }) => name),
        review: {
          digest: filesHash(
            new Map([...files, ["", Buffer.from(JSON.stringify(folders))]]),
          ),
          files: shown(files),
          replaced: picked.flatMap(({ key, replaced }) =>
            replaced.map(({ path, server = null, as }) => ({
              key,
              path,
              server,
              as,
            })),
          ),
          suspects: placed.flatMap(({ thing: { key }, files: own }) =>
            keysIn(own).map((found) => ({ key, ...found })),
          ),
        },
        changes: [
          ...changedFiles(
            target?.dir === undefined
              ? new Map()
              : filesUnder(target.dir, folders),
            files,
          ),
        ],
      };
    },
  };
}

function shown(files: Files): Exportable["files"] {
  return [...files].map(([path, content]) => ({
    path,
    text: shownText(content),
  }));
}

function refuseTooMuch(files: Files): void {
  const bytes = [...files.values()].reduce(
    (sum, { length }) => sum + length,
    0,
  );

  if (bytes > maxSetupBytes || files.size > maxSetupFiles) {
    throw new InvalidRepository(
      `A setup can't be over ${String(maxSetupBytes / 1024 / 1024)} MB or ${String(maxSetupFiles)} files. Pick less.`,
    );
  }
}

// Where others can install a plugin from, at the version it has here. One
// from a folder of the server's own goes out as files.
function addressOf({
  installedFrom,
}: PluginInfo): { readonly url: string; readonly path?: string } | undefined {
  if (installedFrom === undefined || installedFrom.url.startsWith("file:")) {
    return undefined;
  }

  const { url, path, pinned } = installedFrom;

  return {
    url:
      /^[0-9a-f]{40}$/.test(pinned) && !url.includes("#")
        ? `${url}#${pinned}`
        : url,
    ...(path !== undefined && { path }),
  };
}

function withoutRef(url: string): string {
  return url.replace(/#.*$/, "");
}

function slug(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "setup"
  );
}
