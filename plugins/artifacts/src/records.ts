import {
  fileSize,
  type ServerContext,
  BadRequest,
  Forbidden,
  HttpError,
  NotFound,
  owners,
  type Person,
  type PersonCaller,
  type SessionCaller,
  Type,
} from "@pipoca/plugins";
import { type Actor, blobHash, type Owner } from "@pipoca/protocol";
import type { artifacts } from "../plugin";
import {
  type Access,
  type ArtifactSummary,
  type ArtifactType,
  type Audience,
  type CommentKind,
  inFolder,
  maxFiles,
  type DocStatus,
  type DocType,
  kindOf,
  living,
  type Purpose,
  type Role,
  type Share,
  type Suggestion,
  supported,
  type TemplateMark,
  typeOf,
} from "./artifacts";
import type { peopleColors } from "./canvas";

export interface Row {
  readonly id: string;
  readonly session_id: string | null;
  readonly owner_user_id: string | null;
  readonly title: string;
  readonly created_at: number;
  readonly updated_at: number;
  readonly doc_type: DocType | "none" | null;
  readonly doc_status: DocStatus | null;
  readonly decided_option: string | null;
  readonly decided_title: string | null;
  readonly decision_thread_id: string | null;
  readonly decided_save: number | null;
}

export interface VersionRow {
  readonly number: number;
  readonly name: string;
  readonly hash: string;
  readonly size: number;
  readonly author: string;
  readonly note: string;
  readonly created_at: number;
  readonly label: string | null;
  readonly files: number;
}

export interface FileRow {
  readonly path: string;
  readonly hash: string;
  readonly size: number;
}

// What a save holds: its files, one of them the entry that people open.
export interface Saved {
  readonly entry: string;
  readonly files: readonly FileRow[];
}

export interface CommentRow {
  readonly id: string;
  readonly artifact_id: string;
  readonly version: number;
  readonly parent_id: string | null;
  readonly author_user_id: string | null;
  readonly kind: CommentKind;
  readonly quote: string;
  readonly element: string;
  readonly file: string;
  readonly body: string;
  readonly sent_to_pi: number;
  readonly sent_by_user_id: string | null;
  readonly by_pi: number;
  readonly resolved_at: number | null;
  readonly resolved_by_pi: number;
  readonly asked_at: number | null;
  readonly told_at: number | null;
  readonly created_at: number;
}

export interface StickyRow {
  readonly id: string;
  readonly author_user_id: string | null;
  readonly page: string;
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly color: (typeof peopleColors)[number];
  readonly created_at: number;
}

export interface TemplateRow {
  readonly purpose: Purpose;
  readonly description: string;
  readonly instructions: string;
  readonly example: number;
  readonly saved_by: string | null;
}

export interface SuggestionRow {
  readonly comment_id: string;
  readonly version: number;
  readonly find: string;
  readonly replace: string;
  readonly state: Suggestion["state"];
  readonly decided_by_user_id: string | null;
  readonly saved: number | null;
}

export const version = Type.Object({
  v: Type.Optional(Type.Integer({ minimum: 1 })),
});

export const uploaded = Type.Array(
  Type.Object({
    path: Type.String({ minLength: 1, maxLength: 1024 }),
    hash: Type.String({ pattern: blobHash.source }),
  }),
  { minItems: 1, maxItems: maxFiles },
);

type Context = ServerContext<typeof artifacts>;

// The artifacts and their versions as stored, and what each person and each
// Session may do with them.
export interface Records {
  readonly maxFileBytes: () => number;
  readonly row: (id: string) => Row | undefined;
  readonly versions: (id: string) => readonly VersionRow[];
  readonly filesOf: (id: string, number: number) => readonly FileRow[];
  readonly shownOf: (
    id: string,
    found: VersionRow,
  ) => {
    readonly type: ArtifactType;
    readonly page: string;
  };
  readonly savedOf: (id: string, found: VersionRow) => Saved;
  readonly withEntry: (
    id: string,
    found: VersionRow,
    entry: {
      readonly hash: string;
      readonly size: number;
    },
  ) => Saved;
  readonly shares: (id: string) => readonly Share[];
  readonly pickedServerSystem: () => string | undefined;
  readonly isSystem: (artifact: Row) => boolean;
  readonly isServerSystem: (artifact: Row) => boolean;
  readonly lives: (artifact: Row) => boolean;
  readonly sees: (artifact: Row, person: string) => boolean;
  readonly templateOf: (id: string) => TemplateRow | undefined;
  readonly steers: (artifact: Row, person: string) => boolean;
  readonly access: (artifact: Row, person: string) => Access;
  readonly theirs: (id: string, caller: PersonCaller) => Row;
  readonly nameOf: (person: string | null) => string;
  readonly summary: (artifact: Row, viewer: string | null) => ArtifactSummary;
  readonly versionOf: (artifact: Row, number?: number) => VersionRow;
  readonly content: (
    found: Pick<VersionRow, "number" | "hash">,
  ) => Promise<Uint8Array>;
  readonly fileOf: (
    id: string,
    found: VersionRow,
    path: string | undefined,
  ) => FileRow;
  readonly addVersion: (
    id: string,
    saved: Saved,
    author: Actor,
    note?: string,
  ) => number;
  readonly mark: (artifact: Row, verb: string, person: string) => void;
  readonly publishable: (
    name: string,
    hash: string,
    folder?: readonly {
      readonly path: string;
      readonly hash: string;
    }[],
  ) => Promise<Saved>;
  readonly create: (
    session: string | null,
    owner: Owner,
    title: string,
    saved: Saved,
    author: Actor,
    note?: string,
  ) => string;
  readonly onLatest: (
    base: number | undefined,
    latest: VersionRow,
    stale: () => string,
  ) => void;
  readonly byOf: (author: string) => string;
  readonly onShown: (base: number | undefined, latest: VersionRow) => void;
  readonly decisionThread: (artifact: Row) => CommentRow | undefined;
  readonly personName: (person: string | null, reader: string | null) => string;
  readonly commenter: (id: string, caller: PersonCaller) => Row;
  readonly listening: (
    artifact: Row,
    person: string,
  ) =>
    | {
        readonly session: string;
      }
    | {
        readonly refused: HttpError;
      };
  readonly structuring: (
    artifact: Row,
    person: string,
  ) =>
    | {
        readonly session: string;
      }
    | {
        readonly refused: HttpError;
      };
  readonly steered: (id: string, caller: PersonCaller) => Row;
  readonly reaches: (
    session: {
      readonly id: string;
      readonly ownedBy: Owner;
    },
    artifact: Row,
  ) => boolean;
  readonly sessionArtifact: (caller: SessionCaller, id: string) => Row;
  readonly sessionPerson: (caller: SessionCaller) => Person | undefined;
  readonly sessionPersonId: (caller: SessionCaller) => string | null;
  readonly piWrites: (caller: SessionCaller, artifact: Row) => void;
}

export function artifactRecords({
  blobs,
  clock,
  config,
  log,
  people,
  sessions,
  store,
}: Context): Records {
  const maxFileBytes = (): number => config.get().maxFileBytes;

  const row = (id: string): Row | undefined =>
    store.get<Row>("select * from artifacts_artifacts where id = ?", id);

  const versions = (id: string): readonly VersionRow[] =>
    store.all<VersionRow>(
      "select number, name, hash, size, author, note, created_at, label, (select count(*) from artifacts_files f where f.artifact_id = v.artifact_id and f.number = v.number) as files from artifacts_versions v where artifact_id = ? order by number",
      id,
    );

  const filesOf = (id: string, number: number): readonly FileRow[] =>
    store.all<FileRow>(
      "select path, hash, size from artifacts_files where artifact_id = ? and number = ? order by path",
      id,
      number,
    );

  const shownOf = (
    id: string,
    found: VersionRow,
  ): { readonly type: ArtifactType; readonly page: string } => {
    const type = typeOf(
      found.name,
      filesOf(id, found.number).map(({ path }) => path),
    );

    return { type, page: type === "slides" ? "deck.html" : found.name };
  };

  const savedOf = (id: string, found: VersionRow): Saved => ({
    entry: found.name,
    files: filesOf(id, found.number),
  });

  // The same files with the entry's text changed, as a person's edit is,
  // still within the most a version's files may take.
  const withEntry = (
    id: string,
    found: VersionRow,
    entry: { readonly hash: string; readonly size: number },
  ): Saved => {
    const files = filesOf(id, found.number).map((each) =>
      each.path === found.name ? { ...each, ...entry } : each,
    );

    const size = files.reduce((sum, file) => sum + file.size, 0);

    if (size > maxFileBytes()) {
      throw new HttpError(
        413,
        `${files.length === 1 ? `${found.name} is` : "its files are"} ${fileSize(size)}; artifacts can be up to ${fileSize(maxFileBytes())} on this server`,
        "too_large",
      );
    }

    return { entry: found.name, files };
  };

  const shares = (id: string): readonly Share[] =>
    store
      .all<{ user_id: string; role: Role }>(
        "select user_id, role from artifacts_shares where artifact_id = ? order by user_id",
        id,
      )
      .map(({ user_id, role }) => ({
        userId: user_id,
        name: people.get(user_id)?.name ?? user_id,
        role,
      }));

  const pickedServerSystem = (): string | undefined =>
    store.get<{ system: string }>(
      "select system from artifacts_server_system where id = 1",
    )?.system;

  const isSystem = (artifact: Row): boolean =>
    templateOf(artifact.id) === undefined &&
    shownOf(artifact.id, versionOf(artifact)).type === "system";

  // The team's design system is everyone's to read and use.
  const isServerSystem = (artifact: Row): boolean =>
    artifact.id === pickedServerSystem() && isSystem(artifact);

  // A Markdown doc is edited in place (ADR 0082), but a design system's
  // every save is a version, since its copies name the one they keep.
  const lives = (artifact: Row): boolean =>
    living(kindOf(versionOf(artifact).name) ?? "html") && !isSystem(artifact);

  // An artifact follows its Session; once the Session is gone, its owner
  // keeps it. Named people open it too.
  const sees = (artifact: Row, person: string): boolean =>
    isServerSystem(artifact) ||
    (artifact.session_id !== null &&
      sessions.sees(artifact.session_id, person)) ||
    (artifact.session_id === null &&
      (artifact.owner_user_id === null || artifact.owner_user_id === person)) ||
    store.get(
      "select 1 from artifacts_shares where artifact_id = ? and user_id = ?",
      artifact.id,
      person,
    ) !== undefined;

  const templateOf = (id: string): TemplateRow | undefined =>
    store.get<TemplateRow>(
      "select * from artifacts_templates where artifact_id = ?",
      id,
    );

  // A server template is everyone's to use and only admins' to change.
  const steers = (artifact: Row, person: string): boolean => {
    if (artifact.session_id !== null) {
      return sessions.steers(artifact.session_id, person);
    }

    if (artifact.owner_user_id !== null) {
      return artifact.owner_user_id === person;
    }

    return (
      templateOf(artifact.id) === undefined ||
      people.get(person)?.admin === true
    );
  };

  // Comment access lets a person discuss, never steer the Session: only
  // people who steer it send threads to Pi.
  const access = (artifact: Row, person: string): Access => {
    if (steers(artifact, person)) {
      return "steer";
    }

    return store.get(
      "select 1 from artifacts_shares where artifact_id = ? and user_id = ? and role = 'comment'",
      artifact.id,
      person,
    ) === undefined
      ? "view"
      : "comment";
  };

  const theirs = (id: string, caller: PersonCaller): Row => {
    const found = row(id);

    if (found === undefined || !sees(found, caller.person.id)) {
      throw new NotFound(`no artifact ${id}`);
    }

    return found;
  };

  const nameOf = (person: string | null): string =>
    person === null ? "Team" : (people.get(person)?.name ?? person);

  const audienceOf = (artifact: Row, named: number): Audience => {
    if (artifact.owner_user_id === null) {
      return "team";
    }

    return named > 0 ? "named" : "you";
  };

  // viewer is the person looking, or null for Pi.
  const summary = (artifact: Row, viewer: string | null): ArtifactSummary => {
    const all = versions(artifact.id);
    const last = all.at(-1);
    const named = shares(artifact.id);
    const kind = kindOf(last?.name ?? "") ?? "html";
    const marked = templateOf(artifact.id);

    const template: TemplateMark | null =
      marked === undefined
        ? null
        : {
            scope: artifact.owner_user_id === null ? "server" : "mine",
            for: marked.purpose,
          };

    const type = last === undefined ? kind : shownOf(artifact.id, last).type;

    const inPlace = last !== undefined && lives(artifact);

    return {
      id: artifact.id,
      title: artifact.title,
      kind,
      type,
      template,
      sessionId: artifact.session_id,
      sessionTitle:
        artifact.session_id === null
          ? null
          : (sessions.get(artifact.session_id)?.title ?? null),
      owner: nameOf(artifact.owner_user_id),
      yours: viewer !== null && steers(artifact, viewer),
      audience: audienceOf(artifact, named.length),
      sharedWith: named.map(({ name }) => name),
      openComments:
        store.get<{ count: number }>(
          "select count(*) as count from artifacts_comments where artifact_id = ? and parent_id is null and resolved_at is null",
          artifact.id,
        )?.count ?? 0,
      versions: all.length,
      living: inPlace,
      named: inPlace
        ? all.filter(({ label }) => label !== null).length
        : all.length,
      updatedAt: artifact.updated_at,
      hashes: store
        .all<{ hash: string }>(
          "select hash from artifacts_versions where artifact_id = ? union select hash from artifacts_files where artifact_id = ?",
          artifact.id,
          artifact.id,
        )
        .map(({ hash }) => hash),
      openedAt:
        viewer === null
          ? null
          : (store.get<{ opened_at: number }>(
              "select opened_at from artifacts_opened where user_id = ? and artifact_id = ?",
              viewer,
              artifact.id,
            )?.opened_at ?? null),
    };
  };

  const versionOf = (artifact: Row, number?: number): VersionRow => {
    const all = versions(artifact.id);
    const found = number === undefined ? all.at(-1) : all[number - 1];

    if (found === undefined) {
      throw new NotFound(`no version ${String(number)}`);
    }

    return found;
  };

  const content = async (
    found: Pick<VersionRow, "number" | "hash">,
  ): Promise<Uint8Array> => {
    const kept = await blobs.bytes(found.hash);

    if (kept === undefined) {
      throw new NotFound(`version ${String(found.number)} is missing`);
    }

    return kept;
  };

  const fileOf = (
    id: string,
    found: VersionRow,
    path: string | undefined,
  ): FileRow => {
    const file =
      path === undefined
        ? { path: found.name, hash: found.hash, size: found.size }
        : filesOf(id, found.number).find((each) => each.path === path);

    if (file === undefined) {
      throw new NotFound(
        `version ${String(found.number)} has no ${String(path)}`,
      );
    }

    return file;
  };

  const addVersion = (
    id: string,
    saved: Saved,
    author: Actor,
    note = "",
  ): number => {
    const now = clock.now();
    const number = versions(id).length + 1;
    const entry = saved.files.find(({ path }) => path === saved.entry);
    const before = row(id);
    const asked = before === undefined ? undefined : decisionThread(before);

    // Pi's save once it heard it was decided writes its Decision section,
    // and is the version decided: each until it resolves the thread, and
    // the first after, if it resolved the thread first.
    const decides =
      asked !== undefined &&
      asked.told_at !== null &&
      (asked.resolved_at === null || before?.decided_save === null) &&
      author === `session:${String(before?.session_id)}`;

    if (entry === undefined) {
      throw new BadRequest(`the files don't hold ${saved.entry}`);
    }

    store.transaction(() => {
      store.run(
        "insert into artifacts_versions (artifact_id, number, name, hash, size, author, note, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        number,
        entry.path,
        entry.hash,
        entry.size,
        author,
        note,
        now,
      );

      for (const each of saved.files) {
        store.run(
          "insert into artifacts_files (artifact_id, number, path, hash, size) values (?, ?, ?, ?, ?)",
          id,
          number,
          each.path,
          each.hash,
          each.size,
        );
      }

      store.run(
        "update artifacts_artifacts set updated_at = ? where id = ?",
        now,
        id,
      );

      if (decides) {
        store.run(
          "update artifacts_artifacts set decided_save = coalesce(decided_save, ?) where id = ?",
          number,
          id,
        );

        return;
      }

      // A verdict was on what the doc said before, and what was decided
      // is open again.
      store.run(
        "update artifacts_reviewers set verdict = null where artifact_id = ?",
        id,
      );

      store.run(
        "update artifacts_artifacts set doc_status = 'review' where id = ? and doc_status = 'decided'",
        id,
      );

      store.run(
        "update artifacts_artifacts set decided_option = null, decided_title = null, decision_thread_id = null, decided_save = null where id = ?",
        id,
      );
    });

    if (decides && before !== undefined) {
      mark(
        before,
        "Decided",
        nameOf(asked.sent_by_user_id ?? asked.author_user_id),
      );
    }

    return number;
  };

  // An approval or a decision makes a living doc's newest save a version,
  // or adds a name to the one it is (ADR 0082).
  const mark = (artifact: Row, verb: string, person: string): void => {
    const head = versionOf(artifact);

    if (!lives(artifact)) {
      return;
    }

    const said = `${verb} by `;
    const parts = head.label === null ? [] : head.label.split(" · ");
    const at = parts.findIndex((part) => part.startsWith(said));
    const names = at < 0 ? [] : parts[at]?.slice(said.length).split(", ");

    if (names?.includes(person) === true) {
      return;
    }

    const part = `${said}${[...(names ?? []), person].join(", ")}`;

    store.run(
      "update artifacts_versions set label = ? where artifact_id = ? and number = ?",
      (at < 0 ? [...parts, part] : parts.with(at, part)).join(" · "),
      artifact.id,
      head.number,
    );
  };

  // A file that can be shown as an artifact, or a folder of files with
  // it as their entry, once their bytes are here.
  const publishable = async (
    name: string,
    hash: string,
    folder?: readonly { readonly path: string; readonly hash: string }[],
  ): Promise<Saved> => {
    if (kindOf(name) === undefined) {
      throw new BadRequest(
        `${name} can't be shown as an artifact: publish ${supported}`,
      );
    }

    const each = folder ?? [{ path: name, hash }];

    for (const { path } of each) {
      if (!inFolder(path)) {
        throw new BadRequest(`${path} isn't a path inside the folder`);
      }
    }

    const paths = new Set(each.map(({ path }) => path));

    if (paths.size < each.length) {
      throw new BadRequest("each file's path is in the folder once");
    }

    const clash = each.find(({ path }) =>
      path
        .split("/")
        .slice(0, -1)
        .some((_, at, parts) => paths.has(parts.slice(0, at + 1).join("/"))),
    );

    if (clash !== undefined) {
      throw new BadRequest(
        `${clash.path} is inside a path that is a file in the folder`,
      );
    }

    if (!each.some((file) => file.path === name && file.hash === hash)) {
      throw new BadRequest(`the files don't hold ${name} as uploaded`);
    }

    const files = await Promise.all(
      each.map(async (file): Promise<FileRow> => {
        const size = await blobs.size(file.hash);

        if (size === undefined) {
          throw new HttpError(
            409,
            `${file.path} isn't uploaded yet`,
            "missing",
          );
        }

        return { ...file, size };
      }),
    );

    const size = files.reduce((sum, file) => sum + file.size, 0);

    if (size > maxFileBytes()) {
      throw new HttpError(
        413,
        `${folder === undefined ? `${name} is` : `its files are`} ${fileSize(size)}; artifacts can be up to ${fileSize(maxFileBytes())} on this server`,
        "too_large",
      );
    }

    return { entry: name, files };
  };

  const create = (
    session: string | null,
    owner: Owner,
    title: string,
    saved: Saved,
    author: Actor,
    note?: string,
  ): string => {
    const id = Bun.randomUUIDv7();

    store.run(
      "insert into artifacts_artifacts (id, session_id, owner_user_id, title, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
      id,
      session,
      owners.toSql(owner),
      title,
      clock.now(),
      clock.now(),
    );

    addVersion(id, saved, author, note);
    log("artifact published", { id, session });

    return id;
  };

  // A change made on base goes on only while base is the latest, so it
  // never drops one made meanwhile.
  const onLatest = (
    base: number | undefined,
    latest: VersionRow,
    stale: () => string,
  ): void => {
    if (base === undefined || base === latest.number) {
      return;
    }

    if (base > latest.number) {
      throw new BadRequest(
        `there's no version ${String(base)}; the latest is ${String(latest.number)}`,
      );
    }

    throw new HttpError(409, stale(), "stale");
  };

  const byOf = (author: string): string =>
    author.startsWith("user:") ? nameOf(author.slice("user:".length)) : "Pi";

  // A verdict counts for the text the person had in front of them.
  const onShown = (base: number | undefined, latest: VersionRow): void => {
    onLatest(
      base,
      latest,
      () =>
        `${byOf(latest.author)} changed the text since you opened it. Read what's new first.`,
    );
  };

  // The thread that asks Pi to write the Decision section, while the
  // record is Decided.
  const decisionThread = (artifact: Row): CommentRow | undefined =>
    artifact.doc_status === "decided" && artifact.decision_thread_id !== null
      ? store.get<CommentRow>(
          "select * from artifacts_comments where id = ?",
          artifact.decision_thread_id,
        )
      : undefined;

  const personName = (person: string | null, reader: string | null) => {
    if (person === null) {
      return "Someone";
    }

    return person === reader ? "You" : (people.get(person)?.name ?? person);
  };

  const commenter = (id: string, caller: PersonCaller): Row => {
    const artifact = theirs(id, caller);

    if (access(artifact, caller.person.id) === "view") {
      throw new Forbidden("You can view this artifact but not comment on it.");
    }

    return artifact;
  };

  // The Session a person may hand threads to: the one that published the
  // artifact, while it's there and not archived. No other Session is ever
  // woken by a comment.
  const listening = (
    artifact: Row,
    person: string,
  ): { readonly session: string } | { readonly refused: HttpError } => {
    if (!steers(artifact, person)) {
      return {
        refused: new Forbidden(
          "Only people who can act in its Session send comments to Pi.",
        ),
      };
    }

    const owner =
      artifact.session_id === null
        ? undefined
        : sessions.get(artifact.session_id);

    if (owner === undefined) {
      return {
        refused: new HttpError(
          409,
          "The Session that published this artifact is gone, so Pi can't be asked.",
          "no_session",
        ),
      };
    }

    if (owner.archivedAt !== null) {
      return {
        refused: new HttpError(
          409,
          "The Session is archived. Unarchive it to ask Pi.",
          "archived",
        ),
      };
    }

    return { session: owner.id };
  };

  // The Session whose Pi makes a template of the artifact for the person:
  // its own, there, not archived, and the person's.
  const structuring = (
    artifact: Row,
    person: string,
  ): { readonly session: string } | { readonly refused: HttpError } => {
    const found = listening(artifact, person);

    if ("refused" in found) {
      return found;
    }

    const owner = sessions.get(found.session);

    return owner !== undefined && owners.personId(owner.ownedBy) === person
      ? found
      : {
          refused: new HttpError(
            409,
            "Pi saves templates for the person whose Session it is, and this one isn't yours. Keep everything as an example instead.",
            "not_yours",
          ),
        };
  };

  const steered = (id: string, caller: PersonCaller): Row => {
    const artifact = theirs(id, caller);

    if (!steers(artifact, caller.person.id)) {
      throw new NotFound(`no artifact ${id}`);
    }

    return artifact;
  };

  // What a Session's Pi reads: its own artifacts, and the ones the person
  // it belongs to opens. Team work is no one's, so there it reads the ones
  // the whole team opens.
  const reaches = (
    session: { readonly id: string; readonly ownedBy: Owner },
    artifact: Row,
  ): boolean => {
    const person = owners.personId(session.ownedBy);

    return (
      artifact.session_id === session.id ||
      (person === undefined ? isTeams(artifact) : sees(artifact, person))
    );
  };

  const isTeams = (artifact: Row): boolean => {
    if (artifact.session_id === null) {
      return artifact.owner_user_id === null;
    }

    const from = sessions.get(artifact.session_id);

    return from?.ownedBy === "team" && from.access.kind !== "named";
  };

  const sessionArtifact = (caller: SessionCaller, id: string): Row => {
    const found = row(id);

    if (found === undefined || !reaches(caller.session, found)) {
      throw new NotFound(`no artifact ${id}`);
    }

    return found;
  };

  // Whose templates a Session's Pi uses: the person who owns it. Team
  // work is no one's, so it has only the built-in and server ones, and
  // saves none.
  const sessionPerson = (caller: SessionCaller): Person | undefined => {
    const id = owners.personId(caller.session.ownedBy);

    return id === undefined ? undefined : people.get(id);
  };

  const sessionPersonId = (caller: SessionCaller): string | null =>
    sessionPerson(caller)?.id ?? null;

  // Pi writes on an artifact its Session reaches as whoever started it,
  // so only where they may comment.
  const piWrites = (caller: SessionCaller, artifact: Row): void => {
    const { startedBy } = caller.session;

    if (
      artifact.session_id !== caller.session.id &&
      (startedBy === null || access(artifact, startedBy) === "view")
    ) {
      throw new Forbidden(
        `You can read “${artifact.title}” but not comment on it.`,
      );
    }
  };

  return {
    maxFileBytes,
    row,
    versions,
    filesOf,
    shownOf,
    savedOf,
    withEntry,
    shares,
    pickedServerSystem,
    isSystem,
    isServerSystem,
    lives,
    sees,
    templateOf,
    steers,
    access,
    theirs,
    nameOf,
    summary,
    versionOf,
    content,
    fileOf,
    addVersion,
    mark,
    publishable,
    create,
    onLatest,
    byOf,
    onShown,
    decisionThread,
    personName,
    commenter,
    listening,
    structuring,
    steered,
    reaches,
    sessionArtifact,
    sessionPerson,
    sessionPersonId,
    piWrites,
  };
}
