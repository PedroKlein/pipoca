import type { Log } from "@pipoca/protocol";
import {
  type Dirent,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  type PiPackage,
  type Profile,
  type ProfileContent,
  type ProfileFiles,
  type RepositorySource,
  emptyProfile,
  profilePath,
} from "@pipoca/protocol";
import {
  contentFiles,
  folderEntries,
  folderFiles,
  type Layer,
  maxProfileBytes,
  stacked,
  tooBig,
} from "./files";
import { InvalidProfile } from "./invalid";
import {
  type KeyBox,
  type ModelKeys,
  modelsIn,
  namesIn,
  withoutKeys,
  withSealedKeys,
} from "./model-keys";
import { isRecord } from "./record";

export type StoredProfile = Omit<Profile, "isDefault">;

// Every user has this shared Profile. Until an admin edits it, its folder
// doesn't exist and it is plain Pi (ADR 0041).
export const defaultProfileId = "default";

// Pipoca's own fields, next to Pi's files (ADR 0041).
const metaFile = "profile.json";

export const modelsFile = "models.json";

// The keys written in models.json, sealed, by the names it has instead
// (ADR 0090).
const keysFile = "model-keys.json";

// What the keys of a person's own Pi folder are sealed for.
const piSetup = "pi-setup";

const ids = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// How many Profiles a Profile may build on, one on top of the next.
export const maxBuildsOn = 4;

interface Meta {
  readonly name: string;
  readonly description?: string;
  // No owner means the Profile is shared with every user.
  readonly owner?: string;
  // The Profile this one builds on (ADR 0063).
  readonly buildsOn?: string;
  // The repository folder the Profile came from (ADR 0091).
  readonly source?: RepositorySource;
  readonly createdAt: string;
  // What the Profile turned off of the layers below it (ADR 0074).
  readonly off?: readonly string[];
  // The npm packages whose install scripts run (ADR 0091).
  readonly allowedScripts?: readonly string[];
}

// The Profiles in the server's config folder, one Pi agent folder each
// (ADR 0041). They are read from disk every time, so edits by hand count
// right away.
export class ProfileFolders {
  readonly #root: string;
  readonly #log: Log;
  readonly #box: KeyBox;
  readonly #base: ProfileLayer | undefined;
  readonly #people: string | undefined;

  // The admin's base Profile (ADR 0044) and each person's My defaults
  // (ADR 0063) live outside root, so nobody picks them for a Session.
  constructor(
    root: string,
    log: Log,
    box: KeyBox,
    baseDir?: string,
    peopleDir?: string,
  ) {
    this.#root = root;
    this.#log = log;
    this.#box = box;
    this.#people = peopleDir;

    this.#base =
      baseDir === undefined ? undefined : new ProfileLayer(baseDir, log, box);
  }

  get base(): ProfileLayer | undefined {
    return this.#base;
  }

  // The person's My defaults, under every Profile of theirs.
  defaults(ownerId: string): ProfileLayer | undefined {
    return this.#people === undefined || !ids.test(ownerId)
      ? undefined
      : new ProfileLayer(
          join(this.#people, ownerId, "defaults"),
          this.#log,
          this.#box,
        );
  }

  ids(): readonly string[] {
    const found = entries(this.#root)
      .filter((entry) => entry.isDirectory() && ids.test(entry.name))
      .map(({ name }) => name);

    return [...new Set([defaultProfileId, ...found])];
  }

  read(id: string): StoredProfile | undefined {
    if (!ids.test(id)) {
      return undefined;
    }

    const dir = join(this.#root, id);
    const stats = statSync(dir, { throwIfNoEntry: false });

    if (stats?.isDirectory() !== true) {
      return id === defaultProfileId
        ? {
            id,
            name: nameOf(id),
            description: "",
            ownerId: null,
            buildsOn: null,
            source: null,
            createdAt: new Date(0).toISOString(),
            packages: [],
            agentsMd: "",
            systemMd: "",
            appendSystemMd: "",
            mcpServers: {},
            settings: {},
            off: [],
            allowedScripts: [],
          }
        : undefined;
    }

    const meta = this.#json(join(dir, metaFile));
    const { packages, ...settings } = this.#json(join(dir, "settings.json"));
    const { mcpServers } = this.#json(join(dir, "mcp.json"));

    return {
      id,
      name:
        typeof meta["name"] === "string" && meta["name"] !== ""
          ? meta["name"]
          : nameOf(id),
      description:
        typeof meta["description"] === "string" ? meta["description"] : "",
      ownerId: typeof meta["owner"] === "string" ? meta["owner"] : null,
      buildsOn: typeof meta["buildsOn"] === "string" ? meta["buildsOn"] : null,
      source: sourceOf(meta["source"]),
      createdAt:
        typeof meta["createdAt"] === "string"
          ? meta["createdAt"]
          : stats.mtime.toISOString(),
      packages: Array.isArray(packages) ? (packages as PiPackage[]) : [],
      agentsMd: text(join(dir, "AGENTS.md")),
      systemMd: text(join(dir, "SYSTEM.md")),
      appendSystemMd: text(join(dir, "APPEND_SYSTEM.md")),
      mcpServers: isRecord(mcpServers) ? mcpServers : {},
      settings,
      off: listOf(meta["off"]),
      allowedScripts: listOf(meta["allowedScripts"]),
    };
  }

  // What runners download for a Session of the owner's: the base, their My
  // defaults, the Profiles this one builds on and its own files, the nearer
  // layer winning. Throws ProfileTooBig for a folder runners shouldn't get.
  files(id: string, ownerId?: string): ProfileFiles | undefined {
    const own = this.#ownLayer(id);
    if (!own) {
      return undefined;
    }

    const below = this.buildsOn(id).flatMap(
      (under) => this.#ownLayer(under) ?? [],
    );

    return stacked([...this.#layers(ownerId), ...below.reverse(), own]);
  }

  // The keys sealed out of the models.json of the same layers, by name. With
  // no Profile, those of the layers under every one.
  modelKeys(id: string | undefined, ownerId?: string): ModelKeys {
    const own = id === undefined ? [] : [id, ...this.buildsOn(id)].reverse();
    const defaults = ownerId === undefined ? undefined : this.defaults(ownerId);

    return [
      this.#base?.modelKeys() ?? {},
      defaults?.modelKeys() ?? {},
      ...own.map((each) => this.ownModelKeys(each)),
    ].reduce((under, over) => ({ ...under, ...over }), {});
  }

  ownModelKeys(id: string): ModelKeys {
    return Object.fromEntries(
      Object.entries(this.#sealedKeys(id)).map(([name, sealed]) => [
        name,
        this.#box.open(sealed, modelsFile),
      ]),
    );
  }

  copyModelKeys(from: string, to: string): void {
    this.#keepModelKeys(to, [], {
      ...this.ownModelKeys(from),
      ...this.ownModelKeys(to),
    });
  }

  #sealedKeys(id: string): Readonly<Record<string, string>> {
    return Object.fromEntries(
      Object.entries(this.#json(join(this.#root, id, keysFile))).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  }

  // A person's own Pi agent folder, for them to import. Keys in its
  // models.json are sealed, and one that isn't valid JSON is left out.
  piSetup(dir: string): ProfileFiles {
    const found = folderFiles(dir, "in your Pi agent folder", "/");
    const { [modelsFile]: models, ...files } = found.files;
    const content = Buffer.from(models ?? "", "base64");

    if (modelsIn(content) === undefined) {
      return { ...found, files };
    }

    const sealed = withSealedKeys(content, (key) =>
      this.#box.seal(key, piSetup),
    );

    return {
      ...found,
      files: { ...files, [modelsFile]: sealed.toString("base64") },
    };
  }

  // Seals the keys written in a models.json. Those sealed before stay while
  // the file still names them.
  #keepModelKeys(id: string, names: readonly string[], keys: ModelKeys): void {
    const next = Object.fromEntries([
      ...Object.entries(this.#sealedKeys(id)).filter(([name]) =>
        names.includes(name),
      ),
      ...Object.entries(keys).map(([name, key]) => [
        name,
        this.#box.seal(key, modelsFile),
      ]),
    ]) as Readonly<Record<string, string>>;

    replace(
      join(this.#root, id, keysFile),
      Object.keys(next).length === 0 ? "" : json(next),
    );
  }

  // The base and the owner's My defaults, which sit under every Profile.
  layers(ownerId?: string): ProfileFiles | undefined {
    const layers = this.#layers(ownerId);

    return layers.length === 0 ? undefined : stacked(layers);
  }

  #layers(ownerId?: string): readonly Layer[] {
    const defaults = ownerId === undefined ? undefined : this.defaults(ownerId);

    return [
      this.#base?.layer(baseLayer),
      defaults?.layer(defaultsLayer),
    ].flatMap((layer) => layer ?? []);
  }

  #ownLayer(id: string): Layer | undefined {
    const files = this.ownFiles(id);

    return files && { id, files, off: this.read(id)?.off ?? [] };
  }

  // The Profiles under this one, nearest first. A missing Profile, a loop or
  // more than maxBuildsOn ends the walk there.
  buildsOn(id: string): readonly string[] {
    const found: string[] = [];
    let next = this.read(id)?.buildsOn;

    while (
      typeof next === "string" &&
      next !== id &&
      !found.includes(next) &&
      found.length < maxBuildsOn
    ) {
      const under = this.read(next);
      if (!under) {
        break;
      }

      found.push(next);
      next = under.buildsOn;
    }

    return found;
  }

  // The folder's files without the base Profile, as an export holds them.
  ownFiles(id: string): ProfileFiles | undefined {
    const profile = this.read(id);
    if (!profile) {
      return undefined;
    }

    const dir = join(this.#root, id);

    return statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true
      ? folderFiles(dir, profile.name, dir, profile.allowedScripts)
      : contentFiles(profile);
  }

  entries(
    id: string,
  ): readonly { readonly path: string; readonly size: number }[] {
    return this.#exists(id) ? folderEntries(join(this.#root, id)) : [];
  }

  // A file's content, or undefined for one the Profile doesn't hold.
  file(id: string, path: string): Buffer | undefined {
    return this.entries(id).some((entry) => entry.path === path)
      ? readFileSync(join(this.#root, id, path))
      : undefined;
  }

  // Writes files into the folder, which must stay small enough for runners.
  // Throws InvalidProfile for a path a Profile can't hold, and ProfileTooBig.
  writeFiles(id: string, files: ReadonlyMap<string, Buffer>): void {
    const profile = this.read(id);
    if (!profile) {
      return;
    }

    const dir = join(this.#root, id);

    // Writing through a link could reach outside the folder.
    for (const path of files.keys()) {
      const parts = path.split("/");

      const linked = parts.some(
        (_part, n) =>
          lstatSync(join(dir, ...parts.slice(0, n + 1)), {
            throwIfNoEntry: false,
          })?.isSymbolicLink() === true,
      );

      if (!profilePath(path) || linked) {
        throw new InvalidProfile(`a Profile can't hold ${path}`);
      }
    }

    const kept = this.entries(id)
      .filter(({ path }) => !files.has(path))
      .reduce((total, { size }) => total + size, 0);

    const added = [...files.values()].reduce(
      (total, content) => total + content.length,
      0,
    );

    if (kept + added > maxProfileBytes) {
      throw tooBig(profile.name);
    }

    const models = files.get(modelsFile);

    const unkeyed =
      models &&
      withoutKeys(models, (sealed) => this.#box.open(sealed, piSetup));

    if (unkeyed) {
      mkdirSync(dir, { recursive: true });
      this.#keepModelKeys(id, namesIn(unkeyed.content), unkeyed.keys);
    }

    for (const [path, content] of files) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });

      replace(
        join(dir, path),
        path === modelsFile ? (unkeyed?.content ?? content) : content,
      );
    }
  }

  // Makes the folder hold exactly these files, besides profile.json.
  // Throws ProfileTooBig before changing anything.
  replaceFiles(id: string, files: ReadonlyMap<string, Buffer>): void {
    const size = [...files.values()].reduce(
      (total, content) => total + content.length,
      0,
    );

    if (size > maxProfileBytes) {
      throw tooBig(this.read(id)?.name ?? id);
    }

    for (const { path } of this.entries(id)) {
      if (!files.has(path)) {
        this.deleteFile(id, path);
      }
    }

    // A file can take the place of a folder that held some.
    removeEmpty(join(this.#root, id));

    this.writeFiles(id, files);
  }

  deleteFile(id: string, path: string): boolean {
    if (this.file(id, path) === undefined) {
      return false;
    }

    rmSync(join(this.#root, id, path));

    if (path === modelsFile) {
      this.#keepModelKeys(id, [], {});
    }

    return true;
  }

  #exists(id: string): boolean {
    return (
      ids.test(id) &&
      statSync(join(this.#root, id), {
        throwIfNoEntry: false,
      })?.isDirectory() === true
    );
  }

  // A free id made from the name, such as work-2 when work is taken.
  freeId(name: string): string {
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-")
        .replace(/^[^a-z0-9]+|-+$/g, "")
        .slice(0, 56) || "profile";

    const taken = new Set(this.ids());
    let id = base;
    for (let n = 2; taken.has(id); n++) {
      id = `${base}-${String(n)}`;
    }

    return id;
  }

  // Writes the fields given and leaves the Profile's other files alone, so
  // what people put there by hand stays.
  write(
    id: string,
    meta: Omit<
      StoredProfile,
      "id" | "buildsOn" | "source" | keyof ProfileContent
    > & {
      readonly buildsOn?: string | null;
      readonly source?: RepositorySource | null;
    },
    content: Partial<ProfileContent>,
  ): void {
    const dir = join(this.#root, id);
    mkdirSync(dir, { recursive: true });
    this.#checkEdits(dir, [metaFile, ...edited(content)]);

    const kept = this.#json(join(dir, metaFile));
    const off = listOf(kept["off"]);
    const allowedScripts = listOf(kept["allowedScripts"]);

    replace(
      join(dir, metaFile),
      json({
        name: meta.name,
        ...(meta.description !== "" && { description: meta.description }),
        ...(meta.ownerId !== null && { owner: meta.ownerId }),
        ...(typeof meta.buildsOn === "string" && { buildsOn: meta.buildsOn }),
        ...(meta.source && { source: meta.source }),
        createdAt: meta.createdAt,
        ...(off.length > 0 && { off }),
        ...(allowedScripts.length > 0 && { allowedScripts }),
      } satisfies Meta),
    );

    this.writeContent(id, content);
  }

  writeContent(id: string, content: Partial<ProfileContent>): void {
    const dir = join(this.#root, id);
    mkdirSync(dir, { recursive: true });
    this.#checkEdits(dir, edited(content));

    if (content.settings !== undefined || content.packages !== undefined) {
      const { packages: old, ...settings } = this.#json(
        join(dir, "settings.json"),
      );

      const packages =
        content.packages ?? (Array.isArray(old) ? (old as PiPackage[]) : []);

      const next = {
        ...(content.settings ?? settings),
        ...(packages.length > 0 && { packages }),
      };

      replace(
        join(dir, "settings.json"),
        Object.keys(next).length === 0 ? "" : json(next),
      );
    }

    const texts = [
      ["AGENTS.md", content.agentsMd],
      ["SYSTEM.md", content.systemMd],
      ["APPEND_SYSTEM.md", content.appendSystemMd],
    ] as const;

    for (const [file, value] of texts) {
      if (value !== undefined) {
        replace(join(dir, file), value);
      }
    }

    if (content.mcpServers !== undefined) {
      replace(
        join(dir, "mcp.json"),
        Object.keys(content.mcpServers).length === 0
          ? ""
          : json({ mcpServers: content.mcpServers }),
      );
    }

    if (content.off !== undefined || content.allowedScripts !== undefined) {
      const {
        off = [],
        allowedScripts = [],
        ...meta
      } = {
        ...this.#json(join(dir, metaFile)),
        ...(content.off && { off: content.off }),
        ...(content.allowedScripts && {
          allowedScripts: content.allowedScripts,
        }),
      };

      const next = {
        ...meta,
        ...(listOf(off).length > 0 && { off }),
        ...(listOf(allowedScripts).length > 0 && { allowedScripts }),
      };

      replace(
        join(dir, metaFile),
        Object.keys(next).length === 0 ? "" : json(next),
      );
    }
  }

  remove(id: string): void {
    rmSync(join(this.#root, id), { recursive: true, force: true });
  }

  // An edit keeps what else a file holds, so one with a typo has to be fixed
  // before it, or the edit would drop the rest.
  #checkEdits(dir: string, files: readonly string[]): void {
    for (const file of files) {
      if (this.#read(join(dir, file)) === undefined) {
        throw new InvalidProfile(
          `${file} isn't valid JSON, so nothing was changed. Fix it in the Profile's files first.`,
        );
      }
    }
  }

  #json(path: string): Record<string, unknown> {
    const value = this.#read(path);

    if (value === undefined) {
      this.#log("profile file unreadable", { file: path });
    }

    return value ?? {};
  }

  // Empty when there is no file, undefined when it holds no JSON object.
  #read(path: string): Record<string, unknown> | undefined {
    let source: string;
    try {
      source = readFileSync(path, "utf8");
    } catch {
      return {};
    }

    if (source.trim() === "") {
      return {};
    }

    try {
      const value: unknown = JSON.parse(source);

      return isRecord(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }
}

// A layer under Profiles, the admin's base or a person's My defaults: a Pi
// agent folder like a Profile's, with no owner or name of its own, that
// starts empty.
export class ProfileLayer {
  readonly #dir: string;
  readonly #folder: ProfileFolders;
  readonly #id: string;

  constructor(dir: string, log: Log, box: KeyBox) {
    this.#dir = dir;
    this.#folder = new ProfileFolders(dirname(dir), log, box);
    this.#id = basename(dir);
  }

  read(): ProfileContent {
    const {
      packages,
      agentsMd,
      systemMd,
      appendSystemMd,
      mcpServers,
      settings,
      off,
      allowedScripts,
    } = this.#folder.read(this.#id) ?? emptyProfile;

    return {
      packages,
      agentsMd,
      systemMd,
      appendSystemMd,
      mcpServers,
      settings,
      off,
      allowedScripts,
    };
  }

  layer(id: string): Layer | undefined {
    const files = this.files();

    return files && { id, files, off: this.read().off };
  }

  write(content: Partial<ProfileContent>): void {
    this.#folder.writeContent(this.#id, content);
  }

  files(): ProfileFiles | undefined {
    return this.#folder.files(this.#id);
  }

  modelKeys(): ModelKeys {
    return this.#folder.ownModelKeys(this.#id);
  }

  entries(): readonly { readonly path: string; readonly size: number }[] {
    return this.#folder.entries(this.#id);
  }

  file(path: string): Buffer | undefined {
    return this.#folder.file(this.#id, path);
  }

  // Throws InvalidProfile for a path a Profile can't hold, and ProfileTooBig.
  writeFiles(files: ReadonlyMap<string, Buffer>): void {
    mkdirSync(this.#dir, { recursive: true });
    this.#folder.writeFiles(this.#id, files);
  }

  deleteFile(path: string): boolean {
    return this.#folder.deleteFile(this.#id, path);
  }
}

// How a Profile names the layers under every Profile when it turns off one's
// AGENTS.md or APPEND_SYSTEM.md. No Profile id starts with a colon.
export const baseLayer = ":base";
export const defaultsLayer = ":defaults";

const maxListed = 500;

function listOf(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value
        .filter((entry): entry is string => typeof entry === "string")
        .slice(0, maxListed)
    : [];
}

function removeEmpty(dir: string): void {
  for (const entry of entries(dir).filter((each) => each.isDirectory())) {
    const folder = join(dir, entry.name);

    removeEmpty(folder);

    if (entries(folder).length === 0) {
      rmdirSync(folder);
    }
  }
}

function nameOf(id: string): string {
  return id === defaultProfileId ? "Default" : id;
}

function entries(dir: string): readonly Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function text(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

// An empty text removes the file. Otherwise the new file replaces the old one
// in one rename, so a reader never sees it half written.
function replace(path: string, content: string | Buffer): void {
  if (content === "") {
    rmSync(path, { force: true });

    return;
  }

  const temporary = `${path}.${String(process.pid)}.tmp`;
  writeFileSync(temporary, content);
  renameSync(temporary, path);
}

function sourceOf(value: unknown): RepositorySource | null {
  return isRecord(value) &&
    typeof value["url"] === "string" &&
    typeof value["path"] === "string" &&
    typeof value["commit"] === "string"
    ? {
        url: value["url"],
        path: value["path"],
        commit: value["commit"],
        ...(typeof value["takenAt"] === "string" && {
          takenAt: value["takenAt"],
        }),
        ...(typeof value["hash"] === "string" && { hash: value["hash"] }),
      }
    : null;
}

// The JSON files an edit of the content rewrites.
function edited(content: Partial<ProfileContent>): readonly string[] {
  return [
    ...(content.settings !== undefined || content.packages !== undefined
      ? ["settings.json"]
      : []),
    ...(content.mcpServers === undefined ? [] : ["mcp.json"]),
    ...(content.off === undefined && content.allowedScripts === undefined
      ? []
      : [metaFile]),
  ];
}
