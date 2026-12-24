import { join } from "node:path";
import {
  ArchiveTooBig,
  type ModelInfo,
  type PiPackage,
  type Profile,
  type ProfileContent,
  type ProfileFiles,
  type NewerVersion,
  type RepositorySource,
  type SetupProfile,
  emptyProfile,
  profilePath,
  unzipped,
} from "@pipoca/protocol";
import {
  baseLayer,
  defaultProfileId,
  defaultsLayer,
  maxBuildsOn,
  modelsFile,
  type ProfileFolders,
  type ProfileLayer,
  type StoredProfile,
} from "./folders";
import { InvalidProfile } from "./invalid";
import { modelsListed, withoutKeys } from "./model-keys";
import { isRecord } from "./record";
import { runsCode, runsNewCode } from "./runs-code";
import { versionsKept, withVersions } from "./versions";
import {
  changedFiles,
  type Clone,
  type CloneOptions,
  filesHash,
  InvalidRepository,
  type ListedEntry,
  listedIn,
  picked,
  repositoryFolder,
  shownText,
  readAt,
  readNewer,
} from "@pipoca/repositories";
import { readFileSync } from "node:fs";
import { folderEntries, maxProfileBytes } from "./files";

export interface ProfileStore {
  readonly defaultProfileId: (ownerId: string) => string;
  readonly setDefaultProfile: (ownerId: string, id: string) => void;
  // Unarchived Sessions that run with the Profile.
  readonly profileInUse: (id: string) => boolean;
  // Who last changed the base Profile, whose git logins install its
  // packages on the server (ADR 0044).
  readonly baseEdited: (userId: string) => void;
  readonly baseEditor: () => string | undefined;
  // The people whose default the Profile is.
  readonly defaultFor: (id: string) => readonly string[];
}

// Where the team's pick of its default Profile is kept.
export interface TeamDefault {
  readonly get: () => string | undefined;
  readonly set: (id: string) => void;
}

export type Layer = "base" | "defaults";

// A Profile, or a layer under Profiles, as an export takes it (ADR 0091).
export interface SharedProfile {
  readonly id: string;
  readonly name: string;
  readonly buildsOn: string | null;
  // The repository it was imported from.
  readonly from: string | null;
  readonly files: ReadonlyMap<string, Buffer>;
}

type Rejection =
  "not_found" | "default" | "in_use" | "admin_only" | "team" | "used_by_others";

interface ProfileEntry {
  readonly path: string;
  readonly size: number;
}

type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: Rejection };

// Each user sees their own Profiles and the shared ones, which only admins
// change, and picks their own default (ADR 0041).
export class Profiles {
  readonly #folders: ProfileFolders;
  readonly #store: ProfileStore;
  readonly #teamDefault: TeamDefault;

  constructor(
    folders: ProfileFolders,
    store: ProfileStore,
    teamDefault: TeamDefault = keptInMemory(),
  ) {
    this.#folders = folders;
    this.#store = store;
    this.#teamDefault = teamDefault;
  }

  // Every user's Profiles, which runners keep.
  ids(): readonly string[] {
    return this.#folders.ids();
  }

  // A person's own and shared Profiles, or the team's, which only team work
  // runs on (ADR 0064).
  list(userId: string, { team = false } = {}): readonly Profile[] {
    return this.#folders
      .ids()
      .flatMap((id) => {
        const profile = this.#visible(userId, id);

        return profile && (profile.ownerId === teamOwner) === team
          ? [this.#view(userId, profile)]
          : [];
      })
      .sort(
        (a, b) =>
          Number(b.id === defaultProfileId) -
            Number(a.id === defaultProfileId) || a.name.localeCompare(b.name),
      );
  }

  // A team always has a default Profile, like a person, so team work that
  // names none starts on it. The first ask makes one if the team has none.
  teamDefault(): string {
    const team = this.#folders
      .ids()
      .flatMap((id) => {
        const profile = this.#folders.read(id);

        return profile?.ownerId === teamOwner ? [profile] : [];
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    const stored = this.#teamDefault.get();

    if (stored !== undefined && team.some(({ id }) => id === stored)) {
      return stored;
    }

    const made =
      team[0] === undefined
        ? this.create("", { name: "Default", team: true }, true)
        : undefined;

    const id = made?.ok === true ? made.value.id : (team[0]?.id ?? "");

    // Kept, so a team Profile made later doesn't take over by its name.
    this.#teamDefault.set(id);

    return id;
  }

  get(userId: string, id: string): Profile | undefined {
    const profile = this.#visible(userId, id);

    return profile && this.#view(userId, profile);
  }

  // Throws InvalidProfile when the body isn't a name with Profile content.
  create(userId: string, body: unknown, admin: boolean): Result<Profile> {
    const fields = fieldsOf(body);
    const name = nameOf(fields["name"]);
    const content = contentOf(fields);

    const team = fields["team"] === true;

    if ((fields["shared"] === true || team) && !admin) {
      return { ok: false, reason: "admin_only" };
    }

    const id = this.#folders.freeId(name);
    const ownerId = ownerOf(userId, team, fields["shared"] === true);

    const profile: StoredProfile = {
      id,
      name,
      description: descriptionOf(fields["description"]),
      ownerId,
      buildsOn: this.#buildsOn(id, ownerId, fields["buildsOn"]),
      source: null,
      createdAt: new Date().toISOString(),
      ...content,
    };

    this.#folders.write(profile.id, profile, content);

    return { ok: true, value: this.#view(userId, profile) };
  }

  // Edits reach a Session the next time its Pi process starts (ADR 0031).
  update(
    userId: string,
    id: string,
    body: unknown,
    admin: boolean,
  ): Result<Profile> {
    const profile = this.#visible(userId, id);
    if (!profile) {
      return { ok: false, reason: "not_found" };
    }

    if (!mine(profile, userId) && !admin) {
      return { ok: false, reason: "admin_only" };
    }

    const fields = fieldsOf(body);
    const content = contentOf({ ...profile, ...fields });

    const owner = this.#sharing(userId, profile, fields["shared"], admin);
    if (!owner.ok) {
      return owner;
    }

    const ownerId = owner.value;

    const updated: StoredProfile = {
      ...profile,
      ownerId,
      ...(fields["name"] !== undefined && { name: nameOf(fields["name"]) }),
      ...(fields["description"] !== undefined && {
        description: descriptionOf(fields["description"]),
      }),
      buildsOn:
        "buildsOn" in fields || ownerId !== profile.ownerId
          ? this.#buildsOn(
              id,
              ownerId,
              "buildsOn" in fields ? fields["buildsOn"] : profile.buildsOn,
            )
          : profile.buildsOn,
      ...content,
    };

    const given = Object.fromEntries(
      Object.entries(content).filter(([key]) => key in fields),
    );

    this.#folders.write(id, updated, given);

    return { ok: true, value: this.#view(userId, updated) };
  }

  // An admin shares a Profile of their own, or makes a shared one theirs
  // again while nobody else builds on it or has it as their default
  // (ADR 0074).
  #sharing(
    userId: string,
    profile: StoredProfile,
    shared: unknown,
    admin: boolean,
  ): Result<string | null> {
    if (shared === undefined || shared === (profile.ownerId === null)) {
      return { ok: true, value: profile.ownerId };
    }

    if (typeof shared !== "boolean") {
      throw new InvalidProfile("shared must be true or false");
    }

    if (!admin) {
      return { ok: false, reason: "admin_only" };
    }

    if (profile.ownerId === teamOwner) {
      return { ok: false, reason: "team" };
    }

    if (shared) {
      return { ok: true, value: null };
    }

    if (profile.id === defaultProfileId) {
      return { ok: false, reason: "default" };
    }

    const others =
      this.#folders
        .ids()
        .some(
          (other) =>
            this.#folders.read(other)?.buildsOn === profile.id &&
            this.#folders.read(other)?.ownerId !== userId,
        ) ||
      this.#store.defaultFor(profile.id).some((person) => person !== userId);

    return others
      ? { ok: false, reason: "used_by_others" }
      : { ok: true, value: userId };
  }

  remove(userId: string, id: string, admin: boolean): Result<undefined> {
    const profile = this.#visible(userId, id);
    if (!profile) {
      return { ok: false, reason: "not_found" };
    }

    if (!mine(profile, userId) && !admin) {
      return { ok: false, reason: "admin_only" };
    }

    if (
      id === defaultProfileId ||
      this.#store.defaultProfileId(userId) === id ||
      (profile.ownerId === teamOwner && this.teamDefault() === id)
    ) {
      return { ok: false, reason: "default" };
    }

    if (this.#store.profileInUse(id)) {
      return { ok: false, reason: "in_use" };
    }

    this.#folders.remove(id);

    return { ok: true, value: undefined };
  }

  makeDefault(userId: string, id: string, admin: boolean): Result<Profile> {
    const profile = this.#visible(userId, id);
    if (!profile) {
      return { ok: false, reason: "not_found" };
    }

    if (profile.ownerId === teamOwner && !admin) {
      return { ok: false, reason: "admin_only" };
    }

    if (profile.ownerId === teamOwner) {
      this.#teamDefault.set(id);
    } else {
      this.#store.setDefaultProfile(userId, id);
    }

    return { ok: true, value: this.#view(userId, profile) };
  }

  // A Profile's own files, without the admin's base Profile, as a .tar.gz
  // runners would unpack to the same folder (ADR 0041).
  // Its own files, or with every layer under it as a runner gets them.
  async archive(
    userId: string,
    id: string,
    stacked = false,
  ): Promise<Uint8Array | undefined> {
    const files = stacked
      ? this.#stackedFiles(userId, id)
      : this.#visible(userId, id) && this.#folders.ownFiles(id);

    if (!files) {
      return undefined;
    }

    return new Bun.Archive(decodedFiles(files), { compress: "gzip" }).bytes();
  }

  // What a runner gets for the person's Session on the Profile: a team
  // Profile without anyone's My defaults (ADR 0064).
  stacked(userId: string, id: string): Record<string, string> | undefined {
    const files = this.#stackedFiles(userId, id);

    return (
      files &&
      Object.fromEntries(
        Object.entries(decodedFiles(files)).map(([path, content]) => [
          path,
          content.toString(),
        ]),
      )
    );
  }

  #stackedFiles(userId: string, id: string): ProfileFiles | undefined {
    const profile = this.#visible(userId, id);

    return (
      profile &&
      this.#folders.files(
        id,
        profile.ownerId === teamOwner ? undefined : userId,
      )
    );
  }

  files(userId: string, id: string): readonly ProfileEntry[] | undefined {
    return this.#visible(userId, id) && this.#folders.entries(id);
  }

  file(userId: string, id: string, path: string): Buffer | undefined {
    return this.#visible(userId, id) && this.#folders.file(id, path);
  }

  // Throws InvalidProfile for a path a Profile can't hold, and ProfileTooBig.
  writeFiles(
    userId: string,
    id: string,
    files: ReadonlyMap<string, Buffer>,
    admin: boolean,
  ): Result<undefined> {
    const denied = this.#denied(userId, id, admin);
    if (denied) {
      return denied;
    }

    this.#folders.writeFiles(id, files);

    return { ok: true, value: undefined };
  }

  deleteFile(
    userId: string,
    id: string,
    path: string,
    admin: boolean,
  ): Result<undefined> {
    const denied = this.#denied(userId, id, admin);
    if (denied) {
      return denied;
    }

    return this.#folders.deleteFile(id, path)
      ? { ok: true, value: undefined }
      : { ok: false, reason: "not_found" };
  }

  // A layer under every Profile: the admin's base (ADR 0044), or the
  // person's own My defaults (ADR 0063).
  layer(userId: string, which: Layer): ProfileContent {
    return this.#layer(userId, which)?.read() ?? emptyProfile;
  }

  // The MCP servers a person's Sessions may connect to, as the mcp.json
  // files of the base, their My defaults and the Profiles they see
  // configure them.
  mcpServers(
    userId: string,
  ): readonly { readonly name: string; readonly config: unknown }[] {
    const profiles = this.ids().flatMap(
      (id) => this.#visible(userId, id) ?? [],
    );

    const layers = [this.#folders.base, this.#folders.defaults(userId)]
      .filter((layer) => layer !== undefined)
      .map((layer) => layer.read());

    return [...layers, ...profiles].flatMap(({ mcpServers }) =>
      Object.entries(mcpServers).map(([name, config]) => ({ name, config })),
    );
  }

  // The models listed in the models.json files a person's Sessions can run
  // with, or the team's, so pickers have them before any machine reports them.
  models(userId: string | undefined, team: boolean): readonly ModelInfo[] {
    const profiles = this.ids().filter((id) => {
      const owner = this.#folders.read(id)?.ownerId;

      return team
        ? owner === teamOwner
        : owner === null || (owner !== undefined && owner === userId);
    });

    return [
      this.#folders.base?.file(modelsFile),
      team || userId === undefined
        ? undefined
        : this.#folders.defaults(userId)?.file(modelsFile),
      ...profiles.map((id) => this.#folders.file(id, modelsFile)),
    ].flatMap((file) => (file === undefined ? [] : modelsListed(file)));
  }

  // Throws InvalidProfile when the body isn't Profile content.
  updateLayer(
    userId: string,
    which: Layer,
    body: unknown,
    admin: boolean,
  ): Result<ProfileContent> {
    const layer = this.#writable(userId, which, admin);
    if (!layer.ok) {
      return layer;
    }

    const fields = fieldsOf(body);
    const content = contentOf({ ...layer.value.read(), ...fields });

    layer.value.write(
      Object.fromEntries(
        Object.entries(content).filter(([key]) => key in fields),
      ),
    );

    return { ok: true, value: content };
  }

  layerFiles(userId: string, which: Layer): readonly ProfileEntry[] {
    return this.#layer(userId, which)?.entries() ?? [];
  }

  layerFile(userId: string, which: Layer, path: string): Buffer | undefined {
    return this.#layer(userId, which)?.file(path);
  }

  piSetup(dir: string): ProfileFiles {
    return this.#folders.piSetup(dir);
  }

  // Throws InvalidProfile for a path a Profile can't hold, and ProfileTooBig.
  writeLayerFiles(
    userId: string,
    which: Layer,
    files: ReadonlyMap<string, Buffer>,
    admin: boolean,
  ): Result<undefined> {
    const layer = this.#writable(userId, which, admin);
    if (!layer.ok) {
      return layer;
    }

    layer.value.writeFiles(files);

    return { ok: true, value: undefined };
  }

  deleteLayerFile(
    userId: string,
    which: Layer,
    path: string,
    admin: boolean,
  ): Result<undefined> {
    const layer = this.#writable(userId, which, admin);
    if (!layer.ok) {
      return layer;
    }

    return layer.value.deleteFile(path)
      ? { ok: true, value: undefined }
      : { ok: false, reason: "not_found" };
  }

  // A .tar.gz of a Pi agent folder, such as an exported Profile or someone's
  // own ~/.pi/agent. What machines keep for themselves, such as auth.json,
  // is left out.
  async importArchive(
    userId: string,
    name: string,
    archive: Uint8Array,
  ): Promise<Profile> {
    const entries = await unzipped(archive)
      .then(async (tar) => new Bun.Archive(tar).files())
      .catch((error: unknown) => {
        throw new InvalidProfile(
          error instanceof ArchiveTooBig
            ? error.message
            : "that file isn't a .tar.gz",
        );
      });

    const files = new Map<string, Buffer>();
    for (const [path, file] of entries) {
      const relative = path.replace(/^(\.\/)+/, "");
      if (profilePath(relative)) {
        files.set(relative, Buffer.from(await file.arrayBuffer()));
      }
    }

    return this.#createWith(userId, name, files);
  }

  // An import is a copy the importer owns (ADR 0031).
  import(userId: string, file: unknown): Profile {
    const fields = fieldsOf(file);
    if (fields["pipocaProfile"] !== 1) {
      throw new InvalidProfile("not a Pipoca Profile file");
    }

    const {
      shared: _ignored,
      // Whoever made the file doesn't decide which install scripts run here.
      allowedScripts: __ignored,
      ...owned
    } = fields;

    const created = this.create(userId, owned, false);
    if (!created.ok) {
      throw new InvalidProfile(created.reason);
    }

    return created.value;
  }

  // The Profiles a clone's pipoca.json lists, with every file and what in
  // them runs code (ADR 0091).
  reviewed(dir: string): readonly SetupProfile[] {
    const listed = listedIn(dir, "profiles");
    let shown = 0;

    return listed.map(({ name, path, buildsOn = null, from = null }) => {
      const entry = { name, path, buildsOn, from };

      try {
        withThoseUnder(listed, [path]);
        const files = folderFiles(dir, path);

        const texts = [...files].map(([file, content]) => {
          const text = shownText(content);
          shown += text.length;

          return { path: file, text };
        });

        if (shown > maxProfileBytes) {
          throw new InvalidRepository("the setup holds too much to show");
        }

        return {
          ...entry,
          files: texts,
          runs: [...runsCode(files)],
          problem: null,
        };
      } catch (error) {
        if (
          error instanceof InvalidRepository ||
          error instanceof InvalidProfile
        ) {
          return { ...entry, files: [], runs: [], problem: error.message };
        }

        throw error;
      }
    });
  }

  // What a person can export: their own Profiles and My defaults, or for the
  // team its Profiles and the Server base. Empty ones are left out.
  shareable(userId: string, team: boolean): readonly SharedProfile[] {
    const which = team ? "base" : "defaults";

    const layer = {
      id: team ? baseLayer : defaultsLayer,
      name: team ? "Server base" : "My defaults",
      buildsOn: null,
      from: null,
      files: new Map(
        this.layerFiles(userId, which).flatMap(({ path }) => {
          const content = this.layerFile(userId, which, path);

          return content ? [[path, content] as const] : [];
        }),
      ),
    };

    return [
      ...this.list(userId, { team })
        .filter(({ ownerId }) => ownerId !== null)
        .map(({ id, name, buildsOn, source }) => ({
          id,
          name,
          buildsOn,
          from: source?.url ?? null,
          files: this.#contents(id),
        })),
      layer,
    ].filter(({ files }) => files.size > 0);
  }

  // The packages without an exact version in the picked folders and those
  // they build on.
  loosePackages(dir: string, paths: readonly string[]): readonly string[] {
    const listed = listedIn(dir, "profiles");

    return [
      ...new Set(
        withThoseUnder(listed, paths)
          .flatMap(({ path }) => runsCode(folderFiles(dir, path)))
          .flatMap(({ kind, unpinned }) =>
            kind === "package" && unpinned !== undefined ? [unpinned] : [],
          ),
      ),
    ];
  }

  // The picked folders of a clone, and those they build on, as Profiles of the
  // person's or the team's, the picked ones first. Without a url they don't
  // keep where they came from. Takes all of them or none.
  importFrom(
    userId: string,
    { dir, commit }: Clone,
    paths: readonly string[],
    {
      url,
      team = false,
      versions = {},
    }: {
      readonly url?: string | undefined;
      readonly team?: boolean | undefined;
      readonly versions?: Readonly<Record<string, string>> | undefined;
    },
  ): readonly { readonly path: string; readonly profile: Profile }[] {
    const made = new Map<string, Profile>();

    try {
      for (const { name, path, buildsOn } of withThoseUnder(
        listedIn(dir, "profiles"),
        paths,
      )) {
        const profile = this.#createWith(
          userId,
          name,
          withVersions(folderFiles(dir, path), versions),
          url === undefined ? undefined : { url, path, commit, takenAt: now() },
          team,
        );

        made.set(path, profile);

        const under = buildsOn === undefined ? undefined : made.get(buildsOn);

        if (under) {
          this.#folders.write(
            profile.id,
            {
              ...profile,
              buildsOn: this.#buildsOn(profile.id, profile.ownerId, under.id),
            },
            {},
          );
        }
      }
    } catch (error) {
      for (const { id } of made.values()) {
        this.#folders.remove(id);
      }

      throw error;
    }

    const pickedFirst = new Set([
      ...paths.filter((path) => made.has(path)),
      ...made.keys(),
    ]);

    return [...pickedFirst].map((path) => {
      const id = made.get(path)?.id ?? never(path);

      return {
        path,
        profile: this.#view(userId, this.#folders.read(id) ?? never(id)),
      };
    });
  }

  // What the repository a Profile came from holds now, next to its files.
  async newer(
    userId: string,
    id: string,
    admin: boolean,
    clone: CloneOptions = {},
  ): Promise<Result<NewerVersion>> {
    const denied = this.#denied(userId, id, admin);
    const source = this.#folders.read(id)?.source;

    if (denied || !source) {
      return denied ?? { ok: false, reason: "not_found" };
    }

    const own = this.#contents(id);

    const found = await readNewer(
      source,
      ({ dir, commit }) => {
        const came = folderFiles(dir, source.path);
        const files = new Map(withVersions(came, versionsKept(own, came)));
        const models = files.get(modelsFile);

        // As it would be here, with its keys sealed.
        if (models) {
          files.set(modelsFile, withoutKeys(models, (key) => key).content);
        }

        return {
          commit,
          runsCode: runsNewCode(own, files),
          files: changedFiles(own, files),
        };
      },
      clone,
    );

    return {
      ok: true,
      value: {
        edited: filesHash(own) !== source.hash,
        ...(found ?? { commit: source.commit, runsCode: false, files: [] }),
      },
    };
  }

  // Puts the version at the commit in place of the Profile's files, or next
  // to it as a second Profile. Throws RepositoryChanged for another commit.
  async takeNewer(
    userId: string,
    id: string,
    { commit, second }: { readonly commit: string; readonly second: boolean },
    admin: boolean,
    clone: CloneOptions = {},
  ): Promise<Result<Profile>> {
    const denied = this.#denied(userId, id, admin);
    const profile = this.#folders.read(id);
    const source = profile?.source;

    if (denied || !source) {
      return denied ?? { ok: false, reason: "not_found" };
    }

    return readAt(
      source,
      commit,
      ({ dir }) => {
        const came = folderFiles(dir, source.path);

        const files = withVersions(
          came,
          versionsKept(this.#contents(id), came),
        );

        const { url, path } = source;
        const taken = { url, path, commit, takenAt: now() };

        if (second) {
          const team = profile.ownerId === teamOwner;

          return {
            ok: true,
            value: this.#createWith(userId, profile.name, files, taken, team),
          };
        }

        this.#folders.replaceFiles(id, files);
        this.#cameFrom(id, taken);

        return {
          ok: true,
          value: this.#view(userId, this.#folders.read(id) ?? profile),
        };
      },
      clone,
    );
  }

  // One that followed its repository couldn't be edited, so it is as it came
  // (ADR 0091).
  markFollowers(): void {
    for (const id of this.#folders.ids()) {
      const source = this.#folders.read(id)?.source;

      if (source && source.hash === undefined) {
        this.#cameFrom(id, source);
      }
    }
  }

  #contents(id: string): ReadonlyMap<string, Buffer> {
    return new Map(
      this.#folders.entries(id).flatMap(({ path }) => {
        const content = this.#folders.file(id, path);

        return content ? [[path, content] as const] : [];
      }),
    );
  }

  #cameFrom(id: string, source: RepositorySource): void {
    const profile = this.#folders.read(id);

    if (profile) {
      this.#folders.write(
        id,
        {
          ...profile,
          source: {
            ...source,
            hash: filesHash(this.#contents(id)),
          },
        },
        {},
      );
    }
  }

  // A Profile of the person's own with the same files, which they can edit.
  // A copy of a team Profile is the team's too, so only an admin makes one.
  copy(userId: string, id: string, admin: boolean): Result<Profile> {
    const profile = this.#visible(userId, id);
    if (!profile) {
      return { ok: false, reason: "not_found" };
    }

    const team = profile.ownerId === "team";

    if (team && !admin) {
      return { ok: false, reason: "admin_only" };
    }

    const made = this.#createWith(
      userId,
      `${profile.name} copy`,
      this.#contents(id),
      undefined,
      team,
    );

    this.#folders.copyModelKeys(id, made.id);

    this.#folders.writeContent(made.id, {
      allowedScripts: profile.allowedScripts,
    });

    return {
      ok: true,
      value: this.#view(userId, this.#folders.read(made.id) ?? made),
    };
  }

  #createWith(
    userId: string,
    name: string,
    files: ReadonlyMap<string, Buffer>,
    source?: RepositorySource,
    team = false,
  ): Profile {
    const created = this.create(userId, { name, team }, team);
    if (!created.ok) {
      throw new InvalidProfile(created.reason);
    }

    try {
      this.#folders.writeFiles(created.value.id, files);

      if (source) {
        this.#cameFrom(created.value.id, source);
      }
    } catch (error) {
      this.#folders.remove(created.value.id);
      throw error;
    }

    return this.#view(
      userId,
      this.#folders.read(created.value.id) ?? created.value,
    );
  }

  #denied(
    userId: string,
    id: string,
    admin: boolean,
  ): { readonly ok: false; readonly reason: Rejection } | undefined {
    const profile = this.#visible(userId, id);
    if (!profile) {
      return { ok: false, reason: "not_found" };
    }

    return !mine(profile, userId) && !admin
      ? { ok: false, reason: "admin_only" }
      : undefined;
  }

  // A Profile builds on one its owner can see, a shared Profile only on a
  // shared one and a team Profile only on a team one, so nobody gets someone
  // else's files. Throws InvalidProfile.
  #buildsOn(id: string, ownerId: string | null, value: unknown): string | null {
    if (value === undefined || value === null || value === "") {
      return null;
    }

    const under =
      typeof value === "string" ? this.#folders.read(value) : undefined;

    if (
      under === undefined ||
      (under.ownerId !== ownerId &&
        (under.ownerId !== null || ownerId === teamOwner))
    ) {
      throw new InvalidProfile(
        "a Profile can only build on a Profile you can use",
      );
    }

    const chain = [under.id, ...this.#folders.buildsOn(under.id)];

    if (chain.includes(id)) {
      throw new InvalidProfile(`${under.name} already builds on this Profile`);
    }

    if (chain.length > maxBuildsOn) {
      throw new InvalidProfile(
        `a Profile can build on at most ${String(maxBuildsOn)} others`,
      );
    }

    return under.id;
  }

  #layer(userId: string, which: Layer): ProfileLayer | undefined {
    return which === "base"
      ? this.#folders.base
      : this.#folders.defaults(userId);
  }

  // Only admins change the base; everyone changes their own My defaults.
  #writable(
    userId: string,
    which: Layer,
    admin: boolean,
  ): Result<ProfileLayer> {
    const layer = this.#layer(userId, which);
    if (!layer) {
      return { ok: false, reason: "not_found" };
    }

    if (which === "base") {
      if (!admin) {
        return { ok: false, reason: "admin_only" };
      }

      this.#store.baseEdited(userId);
    }

    return { ok: true, value: layer };
  }

  #visible(userId: string, id: string): StoredProfile | undefined {
    const profile = this.#folders.read(id);

    return profile?.ownerId === null ||
      profile?.ownerId === teamOwner ||
      profile?.ownerId === userId
      ? profile
      : undefined;
  }

  #view(userId: string, profile: StoredProfile): Profile {
    return {
      ...profile,
      isDefault:
        profile.ownerId === teamOwner
          ? this.teamDefault() === profile.id
          : this.#store.defaultProfileId(userId) === profile.id,
    };
  }
}

const teamOwner = "team";

function never(id: string): never {
  throw new Error(`Profile ${id} is gone`);
}

function now(): string {
  return new Date().toISOString();
}

function keptInMemory(): TeamDefault {
  let id: string | undefined;

  return {
    get: () => id,
    set: (next) => {
      id = next;
    },
  };
}

function ownerOf(
  userId: string,
  team: boolean,
  shared: boolean,
): string | null {
  if (team) {
    return teamOwner;
  }

  return shared ? null : userId;
}

// Only admins change shared and team Profiles.
function mine(profile: StoredProfile, userId: string): boolean {
  return profile.ownerId === userId;
}

function fieldsOf(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new InvalidProfile("body must be an object");
  }

  return value;
}

function decodedFiles(files: ProfileFiles): Record<string, Buffer> {
  return Object.fromEntries(
    Object.entries(files.files).map(([path, content]) => [
      path,
      Buffer.from(content, "base64"),
    ]),
  );
}

function nameOf(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new InvalidProfile("name must be a non-empty string");
  }

  return value.trim();
}

const maxDescription = 300;

function descriptionOf(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }

  if (typeof value !== "string" || value.trim().length > maxDescription) {
    throw new InvalidProfile(
      `description must be text of at most ${String(maxDescription)} characters`,
    );
  }

  return value.trim();
}

function contentOf(fields: Record<string, unknown>): ProfileContent {
  const settings = objectOf("settings", fields["settings"]);
  if ("packages" in settings) {
    throw new InvalidProfile("settings can't hold packages; use packages");
  }

  return {
    packages: packagesOf(fields["packages"]),
    agentsMd: textOf("agentsMd", fields["agentsMd"]),
    systemMd: textOf("systemMd", fields["systemMd"]),
    appendSystemMd: textOf("appendSystemMd", fields["appendSystemMd"]),
    mcpServers: objectOf("mcpServers", fields["mcpServers"]),
    settings,
    off: namesOf("off", fields["off"]),
    allowedScripts: namesOf("allowedScripts", fields["allowedScripts"]),
  };
}

const maxListed = 500;

function namesOf(key: string, value: unknown): readonly string[] {
  if (value === undefined || value === null) {
    return [];
  }

  if (
    !Array.isArray(value) ||
    value.length > maxListed ||
    !value.every(
      (entry) =>
        typeof entry === "string" && entry !== "" && entry.length <= 512,
    )
  ) {
    throw new InvalidProfile(
      `${key} must be a list of at most ${String(maxListed)} item names`,
    );
  }

  return [...new Set(value as string[])];
}

function textOf(key: string, value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }

  if (typeof value !== "string") {
    throw new InvalidProfile(`${key} must be a string`);
  }

  return value;
}

function objectOf(key: string, value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) {
    return {};
  }

  if (!isRecord(value)) {
    throw new InvalidProfile(`${key} must be an object`);
  }

  return value;
}

function packagesOf(value: unknown): readonly PiPackage[] {
  if (value === undefined || value === null) {
    return [];
  }

  if (!Array.isArray(value)) {
    throw new InvalidProfile("packages must be a list");
  }

  return value.map(packageOf);
}

const filters = ["extensions", "skills", "prompts", "themes"] as const;

function packageOf(value: unknown): PiPackage {
  if (typeof value === "string" && value.trim() !== "") {
    return value.trim();
  }

  if (
    !isRecord(value) ||
    typeof value["source"] !== "string" ||
    value["source"].trim() === ""
  ) {
    throw new InvalidProfile(
      "each package must be a source or an object with a source",
    );
  }

  const { autoload } = value;
  if (autoload !== undefined && typeof autoload !== "boolean") {
    throw new InvalidProfile("a package's autoload must be true or false");
  }

  const filtered = filters.flatMap((key) => {
    const list = value[key];
    if (list === undefined) {
      return [];
    }

    if (!Array.isArray(list) || !list.every((x) => typeof x === "string")) {
      throw new InvalidProfile(`a package's ${key} must be a list of strings`);
    }

    return [[key, list] as const];
  });

  return {
    source: value["source"].trim(),
    ...(autoload !== undefined && { autoload }),
    ...Object.fromEntries(filtered),
  };
}

// The listed entries at the paths and all those they build on, which come
// before them.
function withThoseUnder(
  listed: readonly ListedEntry[],
  paths: readonly string[],
): readonly ListedEntry[] {
  const coming = new Set<ListedEntry>();

  const add = (path: string, above: readonly string[]): void => {
    if (above.includes(path)) {
      throw new InvalidProfile(`${path} builds on itself`);
    }

    for (const entry of picked(listed, [path])) {
      if (entry.buildsOn !== undefined) {
        add(entry.buildsOn, [...above, path]);
      }

      coming.add(entry);
    }
  };

  for (const path of paths) {
    add(path, []);
  }

  return [...coming];
}

// The files of a folder in a clone, which must stay inside it.
function folderFiles(dir: string, path: string): ReadonlyMap<string, Buffer> {
  const folder = repositoryFolder(dir, path);
  const entries = folderEntries(folder);

  if (entries.reduce((sum, { size }) => sum + size, 0) > maxProfileBytes) {
    throw new InvalidRepository(
      `${path} is over ${String(maxProfileBytes / 1024 / 1024)} MB`,
    );
  }

  return new Map(
    entries.map(({ path: file }) => [file, readFileSync(join(folder, file))]),
  );
}
