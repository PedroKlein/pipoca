import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import {
  BadRequest,
  Forbidden,
  isHttpError,
  type Sharing,
} from "@pipoca/plugins";
import {
  errorText,
  type ImportSetup,
  type Log,
  type Owner,
  type SetupFile,
  type SetupItem,
  type SetupPlugin,
} from "@pipoca/protocol";
import {
  type Clone,
  InvalidRepository,
  itemsIn,
  type ListedPlugin,
  manifestFound,
  pluginsIn,
  readable,
  refuseLinks,
  repositoryFile,
  repositoryFolder,
} from "@pipoca/repositories";
import { pluginIn, pluginTexts } from "../../../installed";
import { isUpload } from "../../../setups";
import type { ApiDeps, Group } from "../deps";
import { packageVersions } from "../package-versions";
import { changedSince, checkFetchable } from "../private-address";
import { exportRoutes } from "./exports";
import { changed } from "./plugins";
import type { Handlers, PersonCaller } from "../router";

// Setups shared as git repositories or files (ADR 0091).
export function setupRoutes(deps: ApiDeps): Handlers<Group<"setups">> {
  const { profiles, plugins, setups, log } = deps;

  const open = async <T>(
    source: { readonly url: string; readonly commit?: string },
    caller: PersonCaller,
    work: (clone: Clone) => Promise<T> | T,
  ): Promise<T> => {
    const owner: Owner = `person:${caller.id}`;

    return setups.open(
      { ...source, person: caller.id },
      async () => checkFetchable(source.url, owner, plugins),
      work,
    );
  };

  const versions = packageVersions(plugins, log);

  // The versions the person set, and the ones packages without one install
  // now, as when a Profile is saved.
  const allVersions = async (
    { dir }: Clone,
    { profiles: paths, versions: set = {}, team }: ImportSetup,
    caller: PersonCaller,
  ): Promise<Readonly<Record<string, string>>> => {
    const owner: Owner = team === true ? "team" : `person:${caller.id}`;

    const loose = profiles
      .loosePackages(dir, paths)
      .filter((source) => !Object.hasOwn(set, source));

    const found = await Promise.all(
      loose.map(async (source) => {
        const { exact } = await versions.find(source, owner);

        if (exact === null) {
          throw new BadRequest(
            `Pipoca couldn't find which version of ${source} to keep. Try again, or ask whoever shared it to name one.`,
          );
        }

        return [source, exact] as const;
      }),
    );

    return { ...Object.fromEntries(found), ...set };
  };

  return {
    ...exportRoutes(deps),
    "setups.read": async ({ query: { url }, caller }) =>
      open({ url }, caller, async ({ dir, commit }) => ({
        commit,
        found: manifestFound(dir),
        readme: readmeIn(dir),
        profiles: [...profiles.reviewed(dir)],
        plugins: await Promise.all(
          pluginsIn(dir).map(async (each) => pluginListed(dir, each)),
        ),
        items: await itemsListed(dir, plugins.sharing, log),
      })),
    "setups.plugin": async ({ query: { url, path, commit }, caller }) =>
      open(
        { url, ...(commit !== undefined && { commit }) },
        caller,
        async (clone) => {
          const folder = repositoryFolder(clone.dir, path ?? ".");
          const { id, description, parts = [] } = await pluginIn(folder);

          return {
            id,
            description,
            parts,
            ...(await pluginTexts(folder)),
            commit: clone.commit,
          };
        },
      ).catch(changedSince),
    "setups.plugin.install": async ({ body, caller }) => {
      const { url, path, commit } = body;

      return open({ url, commit }, caller, async ({ dir }) =>
        changed(
          await plugins.install({
            folder: repositoryFolder(dir, path ?? "."),
            ...(!isUpload(url) && {
              source: {
                url: unpinned(url, commit),
                ...(path !== undefined && { path }),
                pinned: commit,
              },
            }),
          }),
        ),
      ).catch(changedSince);
    },
    "setups.import": async ({ body, caller }) => {
      const { url, commit, team = false } = body;

      if (caller.team || (team && !caller.admin)) {
        throw new Forbidden("Only an admin imports for the team.");
      }

      const made = await open({ url, commit }, caller, async (clone) =>
        profiles.importFrom(caller.id, clone, body.profiles, {
          url: isUpload(url) ? undefined : url,
          team,
          versions: await allVersions(clone, body, caller),
        }),
      ).catch(changedSince);

      log("setup imported", {
        commit,
        team,
        profiles: made.map(({ profile }) => profile.id),
      });

      return [...made];
    },
    "setups.uploads.create": async ({ request, query, caller }) => ({
      url: await setups.keep(caller.id, await request.bytes(), query.name),
    }),
  };
}

// An export names the commit it was at. Without it, the plugin can update.
function unpinned(url: string, commit: string): string {
  return url.endsWith(`#${commit}`) ? url.slice(0, -commit.length - 1) : url;
}

async function pluginListed(
  dir: string,
  listed: ListedPlugin,
): Promise<SetupPlugin> {
  const unread = {
    ...listed,
    id: null,
    description: "",
    parts: [],
    problem: null,
  };

  if (listed.url !== null) {
    return unread;
  }

  try {
    const {
      id,
      description,
      parts = [],
    } = await pluginIn(repositoryFolder(dir, listed.path));

    return { ...unread, id, description, parts };
  } catch (error) {
    if (error instanceof InvalidRepository) {
      return { ...unread, problem: error.message };
    }

    throw error;
  }
}

// Items are small, and the page gets all their text at once.
const maxItemFiles = 100;
const maxItemsBytes = 5 * 1024 * 1024;

async function itemsListed(
  dir: string,
  sharingOf: (plugin: string) => Sharing | undefined,
  log: Log,
): Promise<SetupItem[]> {
  const items: SetupItem[] = [];
  let bytes = 0;

  for (const listed of itemsIn(dir)) {
    const item = { ...listed, files: [], found: null, problem: null };

    try {
      const files = await itemFiles(dir, listed.path);

      bytes += files.reduce((sum, { text }) => sum + text.length, 0);

      if (bytes > maxItemsBytes) {
        throw new InvalidRepository("the setup's items hold too much to show");
      }

      items.push({
        ...item,
        files,
        ...itemRead(sharingOf(listed.plugin), files, (error) => {
          log("setup item not read", {
            plugin: listed.plugin,
            error: errorText(error),
          });
        }),
      });
    } catch (error) {
      if (!(error instanceof InvalidRepository)) {
        throw error;
      }

      items.push({ ...item, problem: error.message });
    }
  }

  return items;
}

// What the item's plugin says of it, which nothing but a refusal of its own
// may explain, since other errors describe this server.
function itemRead(
  sharing: Sharing | undefined,
  files: readonly SetupFile[],
  failed: (error: unknown) => void,
): Partial<Pick<SetupItem, "found" | "problem">> {
  if (sharing === undefined) {
    return {};
  }

  try {
    const {
      summary,
      also = [],
      runsCode = false,
      missing = [],
      profiles = [],
      value,
    } = sharing.read(
      Object.fromEntries(files.map(({ path, text }) => [path, text])),
    );

    return {
      found: {
        summary,
        also: [...also],
        runsCode,
        missing: [...missing],
        profiles: [...profiles],
        value: JSON.parse(JSON.stringify(value)) as unknown,
      },
    };
  } catch (error) {
    if (isHttpError(error)) {
      return { problem: error.message };
    }

    failed(error);

    return { problem: "its plugin couldn’t read it" };
  }
}

// Every file of the item's folder. What the page would show another way than
// the plugin reads it is refused.
async function itemFiles(dir: string, path: string): Promise<SetupFile[]> {
  const folder = repositoryFolder(dir, path);

  await refuseLinks(folder);

  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  });

  const paths = entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
    .sort();

  if (paths.length > maxItemFiles) {
    throw new InvalidRepository(
      `it has more than ${String(maxItemFiles)} files`,
    );
  }

  return paths.map((file) => {
    const text = repositoryFile(folder, file);

    if (readable(Buffer.from(text)) !== text) {
      throw new InvalidRepository(
        `${file} is too long to show, or holds text no page can show`,
      );
    }

    return { path: file, text };
  });
}

function readmeIn(dir: string): string | null {
  try {
    return repositoryFile(dir, "README.md");
  } catch {
    return null;
  }
}
