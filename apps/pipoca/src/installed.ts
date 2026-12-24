import { randomUUID } from "node:crypto";
import {
  cp,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { PluginDefinition } from "@pipoca/plugins";
import type { ServerPart } from "@pipoca/plugins/host";
import type {
  Log,
  PluginContents,
  PluginManifest,
  PluginNewer,
} from "@pipoca/protocol";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { bundlePlugin, importedDefinition, type PluginParts } from "./bundle";
import {
  type FetchedPlugin,
  kernelKeys,
  type PluginSource,
} from "@pipoca/pluginhost";
import { builtInPlugins, definedManifest } from "./built-in";
import { definedParts, type Part } from "./parts";
import {
  changedFiles,
  fetchSnapshot,
  InvalidRepository,
  refuseLinks,
  repositoryFolder,
  readable,
  shownText,
  withClone,
} from "@pipoca/repositories";

// A plugin installed into the plugins folder, one folder each, named by its
// id (ADR 0022). Only the ones turned on are built and imported, since that
// runs the plugin's code.
export interface InstalledPlugin {
  readonly manifest: PluginManifest;
  readonly on: boolean;
  // Its definePlugin and server part, once it is on.
  readonly definition?: PluginDefinition;
  readonly part?: ServerPart;
  // The web part's bundle.
  readonly web?: string;
  // The Session part's bundle, and its SHA-256 that runners ask for it by.
  readonly session?: { readonly path: string; readonly hash: string };
  // Why its manifest or, when it is on, its code couldn't load.
  readonly error?: string;
  // Where it was installed from, unless it was put in the folder by hand.
  readonly source?: PluginSource;
  // A hash of its files, which the user reviews before turning it on.
  readonly digest?: string;
}

const sourceFile = ".source.json";

// What the server makes or keeps in a plugin's folder itself.
const reserved = new Set([sourceFile, ".build", "node_modules", ".git"]);
const idPattern = /^[a-z][a-z0-9-]*$/;

// Which are on comes from the plugins key in pipoca.json.
export async function installedPlugins(
  root: string,
  log: Log,
  isOn: (id: string) => boolean,
): Promise<InstalledPlugin[]> {
  const builtIn = new Set(builtInPlugins.map(({ id }) => id));

  const folders = await readdir(root).catch((error: unknown) => {
    if (isMissing(error)) {
      return [];
    }

    throw error;
  });

  // What an install or update that didn't finish left behind.
  await Promise.all(
    folders
      .filter((name) => /^\.(install|old)-/.test(name))
      .map(async (name) =>
        rm(join(root, name), { recursive: true, force: true }),
      ),
  );

  const named = folders.filter((name) => {
    if (name.startsWith(".")) {
      return false;
    }

    const error = skipReason(name, builtIn);

    if (error !== undefined) {
      log("installed plugin skipped", { folder: name, error });
    }

    return error === undefined;
  });

  const plugins = await Promise.all(
    named.map(async (name) => {
      const folder = join(root, name);

      if (!(await isFolder(folder))) {
        return [];
      }

      const source = await sourceOf(folder);

      return [
        {
          ...(await load(folder, name, isOn(name))),
          ...(source && { source }),
          digest: await digestOf(folder),
        },
      ];
    }),
  );

  for (const plugin of plugins.flat()) {
    log("installed plugin found", {
      plugin: plugin.manifest.id,
      on: plugin.on,
      ...(plugin.error !== undefined && { error: plugin.error }),
    });
  }

  return plugins.flat();
}

let changing = Promise.resolve();

// One install, update or removal at a time, so two can't take one id.
async function oneAtATime<T>(change: () => Promise<T>): Promise<T> {
  const next = changing.then(change);

  changing = next.then(
    () => undefined,
    () => undefined,
  );

  return next;
}

// Installed turned off, so none of its code runs until the user turns it on
// (ADR 0022).
export async function install(
  root: string,
  from: string | FetchedPlugin,
  taken: (id: string) => boolean,
): Promise<InstalledPlugin> {
  return oneAtATime(async () => {
    await mkdir(root, { recursive: true });

    const staging = join(root, `.install-${randomUUID()}`);

    try {
      const source =
        typeof from === "string"
          ? await fetched({ url: from }, staging)
          : await copied(from, staging);

      const manifest = await stagedManifest(staging);

      if (taken(manifest.id) || (await isFolder(join(root, manifest.id)))) {
        throw new Error(`a plugin with the id ${manifest.id} is already here`);
      }

      if (source !== undefined) {
        await writeSource(staging, source);
      }

      await rename(staging, join(root, manifest.id));

      return {
        manifest,
        on: false,
        ...(source && { source }),
        digest: await digestOf(join(root, manifest.id)),
      };
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  });
}

// What is where the plugin was installed from now, next to its files here.
// When they are the same, it is at the newest version from now on.
export async function newerThan(
  root: string,
  id: string,
  credentials?: Readonly<Record<string, string>>,
): Promise<PluginNewer> {
  return oneAtATime(async () => {
    const folder = join(root, id);
    const installed = await sourceToUpdate(root, id);
    const staging = join(root, `.install-${randomUUID()}`);

    try {
      const source = await fetched(installed, staging, credentials);
      const [here, there] = [await partsOf(folder), await partsOf(staging)];

      const files = changedFiles(
        await contentsOf(folder),
        await contentsOf(staging),
      );

      if (files.length === 0) {
        await writeSource(folder, source);
      }

      return {
        version: source.pinned,
        adds: there.filter((part) => !here.includes(part)),
        files: [...files],
      };
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  });
}

// Puts the version the admin looked at in place, to run when the server
// restarts. It may stay on unless it asks for more than the version turned on.
export async function update(
  root: string,
  id: string,
  version: string,
  credentials?: Readonly<Record<string, string>>,
): Promise<InstalledPlugin> {
  return oneAtATime(async () => {
    const folder = join(root, id);
    const installed = await sourceToUpdate(root, id);
    const staging = join(root, `.install-${randomUUID()}`);

    try {
      const source = await fetched(installed, staging, credentials);

      if (source.pinned !== version) {
        throw new Error(
          "it changed since you looked. Look at the changes again",
        );
      }

      const manifest = await stagedManifest(staging);

      if (manifest.id !== id) {
        throw new Error(`its newest version has the id ${manifest.id}`);
      }

      const trusted = await stagedManifest(folder).catch(() => undefined);

      await writeSource(staging, source);

      const old = join(root, `.old-${randomUUID()}`);

      await rename(folder, old);

      try {
        await rename(staging, folder);
      } catch (error) {
        await rename(old, folder);
        throw error;
      }

      // The running version's bundles are served until the restart rebuilds
      // them, and its dependencies make the next install quicker.
      for (const kept of [".build", "node_modules"]) {
        await rename(join(old, kept), join(folder, kept)).catch(
          (error: unknown) => {
            if (!isMissing(error)) {
              throw error;
            }
          },
        );
      }

      await rm(old, { recursive: true, force: true });

      return {
        manifest,
        on: trusted !== undefined && !asksForMore(trusted, manifest),
        source,
        digest: await digestOf(folder),
      };
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  });
}

async function sourceToUpdate(root: string, id: string): Promise<PluginSource> {
  const source = await sourceOf(join(root, id));

  if (source === undefined) {
    throw new Error(`${id} wasn't installed from a URL, so it can't update`);
  }

  return source;
}

// None for a folder whose manifest is broken, which an update can fix.
async function partsOf(folder: string): Promise<readonly Part[]> {
  return stagedManifest(folder).then(
    ({ parts = [] }) => parts,
    () => [],
  );
}

async function contentsOf(
  folder: string,
): Promise<ReadonlyMap<string, Buffer>> {
  const paths = await filesIn(folder);

  return new Map(
    await Promise.all(
      paths.map(
        async (path) => [path, await readFile(join(folder, path))] as const,
      ),
    ),
  );
}

// Fills the staging folder with the plugin's files as they are now where it
// comes from.
async function fetched(
  { url, path }: Omit<PluginSource, "pinned">,
  staging: string,
  credentials?: Readonly<Record<string, string>>,
): Promise<PluginSource> {
  const options = credentials && { credentials };

  if (path === undefined) {
    const pinned = await fetchSnapshot(url, staging, options);
    await withoutReserved(staging);

    return { url, pinned };
  }

  const pinned = await withClone(
    url,
    async ({ dir, commit }) => {
      await copied({ folder: repositoryFolder(dir, path) }, staging);

      return commit;
    },
    { local: true, ...options },
  );

  return { url, path, pinned };
}

async function copied(
  { folder, source }: FetchedPlugin,
  staging: string,
): Promise<PluginSource | undefined> {
  await cp(folder, staging, { recursive: true, verbatimSymlinks: true });
  await withoutReserved(staging);
  await refuseLinks(staging);

  return source;
}

// What a repository puts where the server keeps its own files is never what a
// person looked at.
async function withoutReserved(folder: string): Promise<void> {
  const names = await readdir(folder);

  await Promise.all(
    names
      .filter(isReserved)
      .map(async (name) =>
        rm(join(folder, name), { recursive: true, force: true }),
      ),
  );
}

type PluginSummary = Pick<PluginManifest, "id" | "description" | "parts">;

// What a folder says of the plugin in it, without running any of its code.
export async function pluginIn(folder: string): Promise<PluginSummary> {
  await refuseLinks(folder);

  return stagedManifest(folder).catch((error: unknown) => {
    throw new InvalidRepository(messageOf(error));
  });
}

const maxPluginBytes = 20 * 1024 * 1024;

// Every file an install would bring from the folder, to look at first.
export async function pluginTexts(
  folder: string,
): Promise<Omit<PluginContents, "commit" | keyof PluginSummary>> {
  await refuseLinks(folder);

  const paths = await filesIn(folder);

  const sizes = await Promise.all(
    paths.map(async (path) => (await stat(join(folder, path))).size),
  );

  if (sizes.reduce((sum, size) => sum + size, 0) > maxPluginBytes) {
    throw new InvalidRepository("The plugin is over 20 MB.");
  }

  const contents = await Promise.all(
    paths.map(
      async (path) => [path, await readFile(join(folder, path))] as const,
    ),
  );

  return {
    files: contents.map(([path, content]) => ({
      path,
      text: shownText(content),
    })),
    unseen: contents.flatMap(([path, content]) =>
      readable(content) === undefined ? [path] : [],
    ),
  };
}

// The files someone wrote, for others to have: nothing a link leads to, and
// nothing that was built or downloaded.
export async function ownFiles(
  folder: string,
): Promise<ReadonlyMap<string, Buffer>> {
  const found = new Map<string, Buffer>();

  const add = async (under: string): Promise<void> => {
    const entries = await readdir(join(folder, under), {
      withFileTypes: true,
    });

    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(under, entry.name);

      if (entry.isDirectory() && !isReserved(entry.name)) {
        await add(path);
      } else if (entry.isFile() && !isReserved(entry.name)) {
        found.set(path, await readFile(join(folder, path)));
      }
    }
  };

  await add("");

  return found;
}

// Every file but what the server keeps.
async function filesIn(folder: string): Promise<readonly string[]> {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  }).catch(() => []);

  return entries
    .filter((entry) => entry.isFile() || entry.isSymbolicLink())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
    .filter((path) => !isReserved(path.split(sep)[0] ?? ""))
    .sort();
}

// Turning a plugin on trusted where its parts ran then.
function asksForMore(trusted: PluginManifest, next: PluginManifest): boolean {
  return (next.parts ?? []).some(
    (part) => trusted.parts?.includes(part) !== true,
  );
}

// A folder that links to a plugin elsewhere loses only the link.
export async function remove(root: string, id: string): Promise<void> {
  return oneAtATime(async () => {
    await rm(join(root, id), { recursive: true, force: true });
  });
}

const identified = Type.Object({
  pipoca: Type.Object({ id: Type.String() }),
});

async function stagedManifest(folder: string): Promise<PluginManifest> {
  const text = await readFile(join(folder, "package.json"), "utf8").catch(
    () => {
      throw new Error("it has no package.json at its top");
    },
  );

  let packageJson: unknown;
  try {
    packageJson = JSON.parse(text);
  } catch {
    throw new Error("its package.json is not JSON");
  }

  if (!Value.Check(identified, packageJson)) {
    throw new Error("its package.json has no pipoca.id");
  }

  const { id } = packageJson.pipoca;
  const error = idProblem(id);

  if (error !== undefined) {
    throw new Error(`pipoca.id ${id}: ${error}`);
  }

  return manifestOf(folder, packageJson, id);
}

const recordedSource = Type.Object({
  url: Type.String(),
  path: Type.Optional(Type.String()),
  pinned: Type.String(),
});

// A missing or broken record means it wasn't installed from a URL.
export async function sourceOf(
  folder: string,
): Promise<PluginSource | undefined> {
  try {
    const source: unknown = JSON.parse(
      await readFile(join(folder, sourceFile), "utf8"),
    );

    if (!Value.Check(recordedSource, source)) {
      return undefined;
    }

    const { url, path, pinned } = source;

    return { url, ...(path !== undefined && { path }), pinned };
  } catch {
    return undefined;
  }
}

async function writeSource(
  folder: string,
  source: PluginSource,
): Promise<void> {
  await writeFile(
    join(folder, sourceFile),
    `${JSON.stringify(source, null, 2)}\n`,
  );
}

async function load(
  folder: string,
  name: string,
  on: boolean,
): Promise<InstalledPlugin> {
  const fallback: PluginManifest = { id: name, title: name, description: "" };

  let manifest: PluginManifest;
  let entry: string;
  try {
    const packageJson: unknown = JSON.parse(
      await readFile(join(folder, "package.json"), "utf8"),
    );

    manifest = manifestOf(folder, packageJson, name);
    entry = entryOf(packageJson);
  } catch (error) {
    return { manifest: fallback, on, error: messageOf(error) };
  }

  if (!on) {
    return { manifest, on };
  }

  // Its definition is code, so until it is on the Plugins page shows what its
  // folder says.
  try {
    const bundles = await bundlePlugin(
      folder,
      await inside(folder, entry),
      await partsInside(folder),
    );

    const { definition, server } = await importedDefinition(
      bundles.definition,
      manifest.id,
    );

    return {
      manifest: {
        ...definedManifest(definition),
        ...(manifest.parts && { parts: manifest.parts }),
      },
      on,
      definition,
      ...(server && { part: server }),
      ...(bundles.web !== undefined && { web: bundles.web }),
      ...(bundles.session !== undefined && {
        session: {
          path: bundles.session,
          hash: new Bun.CryptoHasher("sha256")
            .update(await readFile(bundles.session))
            .digest("hex"),
        },
      }),
    };
  } catch (error) {
    return { manifest, on, error: messageOf(error) };
  }
}

// What a plugin's folder holds now, read again after it changed, without
// running any of its code.
export async function reread(
  root: string,
  id: string,
): Promise<InstalledPlugin> {
  const folder = join(root, id);
  const source = await sourceOf(folder);

  return {
    ...(await load(folder, id, false)),
    ...(source && { source }),
    digest: await digestOf(folder),
  };
}

// Of every file but what the server keeps, so code changed after the user
// looked shows as a change, not only a changed manifest.
async function digestOf(folder: string): Promise<string> {
  const hash = new Bun.CryptoHasher("sha256");

  for (const path of await filesIn(folder)) {
    const at = join(folder, path);

    const content = await readFile(at).catch(async () =>
      readlink(at).catch(() => ""),
    );

    hash.update(
      `${JSON.stringify(path)} ${new Bun.CryptoHasher("sha256").update(content).digest("hex")}\n`,
    );
  }

  return hash.digest("hex");
}

// Case-insensitive, as macOS's file system is.
export function isReserved(name: string): boolean {
  return reserved.has(name.normalize("NFC").toLowerCase());
}

// Builds a plugin that isn't running, so what is wrong shows before the user
// turns it on. Building runs none of its code.
export async function build(root: string, id: string): Promise<void> {
  const folder = join(root, id);

  const packageJson: unknown = JSON.parse(
    await readFile(join(folder, "package.json"), "utf8"),
  );

  await bundlePlugin(
    folder,
    await inside(folder, entryOf(packageJson)),
    await partsInside(folder),
  );
}

// Why a plugin can't have this id, if it can't.
export function idProblem(id: string): string | undefined {
  return skipReason(id, new Set(builtInPlugins.map((each) => each.id)));
}

async function partsInside(folder: string): Promise<PluginParts> {
  return Object.fromEntries(
    await Promise.all(
      Object.entries(definedParts(folder)).map(
        async ([part, path]) => [part, await inside(folder, path)] as const,
      ),
    ),
  );
}

// The real path of a part, which must stay inside the plugin's folder even
// through links.
async function inside(folder: string, part: string): Promise<string> {
  const entry = await realpath(resolve(folder, part));
  const path = relative(await realpath(folder), entry);

  if (isAbsolute(path) || path.split(sep)[0] === "..") {
    throw new Error(`${part} is outside the plugin's folder`);
  }

  return entry;
}

// A plugin names its entry, the file with its definePlugin, and its id
// when it is installed from a URL (ADR 0069).
const pluginPackage = Type.Object({
  description: Type.Optional(Type.String()),
  pipoca: Type.Object({
    entry: Type.String(),
    id: Type.Optional(Type.String()),
  }),
});

function checkedPackage(packageJson: unknown): Static<typeof pluginPackage> {
  if (!Value.Check(pluginPackage, packageJson)) {
    const [error] = Value.Errors(pluginPackage, packageJson);
    const field = error?.instancePath.slice(1).replaceAll("/", ".") ?? "";

    throw new Error(
      `${field === "" ? "package.json" : field} ${error?.message ?? "doesn't fit"}`,
    );
  }

  return packageJson;
}

function entryOf(packageJson: unknown): string {
  return checkedPackage(packageJson).pipoca.entry;
}

function manifestOf(
  folder: string,
  packageJson: unknown,
  id: string,
): PluginManifest {
  const { description, pipoca } = checkedPackage(packageJson);

  if (pipoca.id !== undefined && pipoca.id !== id) {
    throw new Error(`pipoca.id must be the folder's name, ${id}`);
  }

  const parts = Object.keys(definedParts(folder)) as Part[];

  return {
    id,
    title: id,
    description: description ?? "",
    ...(parts.length > 0 && { parts }),
  };
}

function skipReason(
  name: string,
  builtIn: ReadonlySet<string>,
): string | undefined {
  if (!idPattern.test(name)) {
    return "a plugin's folder is its id, in lowercase letters, digits and dashes";
  }

  if (builtIn.has(name)) {
    return "a built-in plugin has this id";
  }

  if (kernelKeys.includes(name)) {
    return "the kernel keeps this id as a key in pipoca.json";
  }

  return undefined;
}

// A folder or a link to one, as when a plugin is developed elsewhere.
async function isFolder(path: string): Promise<boolean> {
  return stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );
}

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "ENOENT";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
