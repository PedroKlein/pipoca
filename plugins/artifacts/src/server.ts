import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  BadRequest,
  defineServer,
  Forbidden,
  HttpError,
  NotFound,
  owners,
  previewAsset,
  type SessionCaller,
  StringEnum,
  Type,
} from "@pipoca/plugins";
import { type Actor, blobHash, isBusy } from "@pipoca/protocol";
import { artifacts } from "../plugin";
import {
  type ActivityKind,
  activityTopics,
  type ArtifactView,
  type Batch,
  type Comment,
  type Decision,
  decisionOptions,
  type DecisionOption,
  optionName,
  type Doc,
  type DocMark,
  textFile,
  type VersionFile,
  type VersionFiles,
  docMark,
  type DocStatus,
  docStatuses,
  docTypes,
  isText,
  type Reaction,
  reactionEmoji,
  kindOf,
  type Published,
  type Suggestion,
  type Verdict,
  type Version,
} from "./artifacts";
import { activityLog } from "./activity";
import { lineDiff } from "@pipoca/protocol";
import { presences, presentations } from "./presence";
import { remember } from "./remember";
import { rendered } from "./render";
import { zip } from "./zip";
import {
  artifactRecords,
  type CommentRow,
  type Row,
  type SuggestionRow,
  type FileRow,
  type VersionRow,
  uploaded,
  version,
} from "./records";
import { canvasRoutes } from "./canvas-routes";
import { templateRoutes } from "./template-routes";
import { designSystems } from "./design-systems";
import { attachment, noticeText, pathOf, occurrences } from "./texts";

const shownMatches = 20;
const maxSlides = 1000;
const shownThreads = 30;

const listed = 500;

const versionFile = Type.Object({
  v: Type.Optional(Type.Integer({ minimum: 1 })),
  path: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
});

const uploadedFiles = Type.Optional(uploaded);

// How long a link to a folder's files lasts once its page opens.
const grantMs = 60 * 60 * 1000;
const grantStepMs = 10 * 60 * 1000;

// Artifacts, their versions' bytes in the plugin's blob store (ADR 0078).
export const server = defineServer(artifacts, (context) => {
  const {
    blobs,
    clock,
    config,
    events,
    log,
    people,
    routes,
    sessions,
    store,
    timer,
    urls,
  } = context;

  const records = artifactRecords(context);

  const {
    maxFileBytes,
    row,
    versions,
    filesOf,
    shownOf,
    savedOf,
    withEntry,
    shares,
    lives,
    sees,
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
    sessionPersonId,
    piWrites,
  } = records;

  const { canvasFor, onFile, stickiesOf } = canvasRoutes(context, records);
  const { systemProblems, usedSystem } = designSystems(context, records);

  templateRoutes(context, records);

  // Links to folders' files last an hour, so a key of the process's own
  // is enough: after a restart a viewer opens the page again.
  const grantKey = randomBytes(32);

  blobs.acceptUploads({ maxBytes: maxFileBytes });

  // What each version's file says it is, and the options it gives a
  // decision, read once.
  const marks = remember<{
    readonly mark: DocMark | undefined;
    readonly options: readonly DecisionOption[];
  }>();

  const markOf = async (latest: VersionRow) => {
    const kind = kindOf(latest.name);

    if (kind === undefined || !isText(kind)) {
      return { mark: undefined, options: [] };
    }

    return marks(latest.hash, async () => {
      const kept = await blobs.bytes(latest.hash);
      const text = kept === undefined ? "" : new TextDecoder().decode(kept);

      return {
        mark: kept === undefined ? undefined : docMark(kind, text),
        options: decisionOptions(kind, text),
      };
    });
  };

  // Someone who can no longer see the doc no longer reviews it.
  const reviewersOf = (
    artifact: Row,
  ): readonly { user_id: string; verdict: Verdict | null }[] =>
    store
      .all<{ user_id: string; verdict: Verdict | null }>(
        "select user_id, verdict from artifacts_reviewers where artifact_id = ? order by added_at, user_id",
        artifact.id,
      )
      .filter(({ user_id }) => sees(artifact, user_id));

  // Whoever is already on it can be named even once their access is off.
  const personNamed = (
    name: string,
    already: readonly string[],
  ): string | undefined =>
    already.find((id) => nameOf(id) === name) ?? people.byName(name)?.id;

  // Resolving the thread that asked Pi leaves the record a version
  // decided: the text as it is, unless Pi saved one. Pi resolving it
  // first may still publish the decision's save next.
  const resolvedDecision = (thread: CommentRow, byPi: boolean): void => {
    const artifact = row(thread.artifact_id);

    if (
      artifact?.decision_thread_id !== thread.id ||
      artifact.doc_status !== "decided" ||
      artifact.decided_save !== null
    ) {
      return;
    }

    mark(
      artifact,
      "Decided",
      nameOf(thread.sent_by_user_id ?? thread.author_user_id),
    );

    if (!byPi) {
      store.run(
        "update artifacts_artifacts set decided_save = ? where id = ?",
        versionOf(artifact).number,
        artifact.id,
      );
    }
  };

  // Each vote of someone who may still vote, oldest first.
  const votesOf = (
    artifact: Row,
  ): readonly { user_id: string; option: string | null }[] =>
    store
      .all<{ user_id: string; option: string | null }>(
        "select user_id, option from artifacts_votes where artifact_id = ? order by voted_at, user_id",
        artifact.id,
      )
      .filter(({ user_id }) => voter(artifact, user_id));

  const voter = (artifact: Row, person: string): boolean =>
    access(artifact, person) !== "view" ||
    reviewersOf(artifact).some(({ user_id }) => user_id === person);

  const decisionOf = (
    artifact: Row,
    status: DocStatus,
    options: readonly DecisionOption[],
    reader: string | null,
  ): Decision => {
    const votes = votesOf(artifact);
    const mine = votes.find(({ user_id }) => user_id === reader);

    const counted = (option: string | null) =>
      option === null || options.some(({ key }) => key === option);

    return {
      options: options.map((each) => ({
        ...each,
        voters: votes
          .filter(({ option }) => option === each.key)
          .map(({ user_id }) => personName(user_id, reader)),
      })),
      abstained: votes
        .filter(({ option }) => option === null)
        .map(({ user_id }) => personName(user_id, reader)),
      yours:
        mine === undefined || !counted(mine.option)
          ? null
          : { option: mine.option },
      votes: reader !== null && voter(artifact, reader),
      votedReviewers: reviewersOf(artifact).filter(({ user_id }) =>
        votes.some((each) => each.user_id === user_id && counted(each.option)),
      ).length,
      chosen:
        status === "decided" && artifact.decided_option !== null
          ? {
              key: artifact.decided_option,
              title: artifact.decided_title ?? artifact.decided_option,
            }
          : null,
      writing: decisionThread(artifact)?.resolved_at === null,
    };
  };

  // What it is as of a version, the latest unless asked.
  const docOf = async (
    artifact: Row,
    person: string | null,
    found = versionOf(artifact),
  ): Promise<Doc | null> => {
    const { mark: file, options } = await markOf(found);
    const type = artifact.doc_type ?? file?.type;

    if (type === undefined || type === "none") {
      return null;
    }

    const status = artifact.doc_status ?? file?.status ?? "draft";

    return {
      type,
      status,
      marked: artifact.doc_type === null ? "file" : "person",
      reviewers: reviewersOf(artifact).map(({ user_id, verdict }) => ({
        name: nameOf(user_id),
        you: user_id === person,
        verdict,
      })),
      ...(type === "design" &&
        (options.length > 0 ||
          (status === "decided" && artifact.decided_option !== null)) && {
          decision: decisionOf(artifact, status, options, person),
        }),
    };
  };

  const activity = activityLog({
    store,
    clock,
    name: (person, reader) => personName(person, reader),
    sees: (id, person) => {
      const artifact = row(id);

      return artifact !== undefined && sees(artifact, person);
    },
    seesSession: (id, person) => sessions.sees(id, person),
    sessionTitle: (id) => sessions.get(id)?.title ?? "team work",
    docType: async (id, person) => {
      const artifact = row(id);

      return artifact === undefined
        ? null
        : ((await docOf(artifact, person))?.type ?? null);
    },
    told: (person, { thread, ...what }) => {
      events.emit(
        "activity",
        {
          ...what,
          url:
            what.session === undefined
              ? `/#plugin/artifacts/${what.artifact ?? ""}/comments${thread === null ? "" : `/${thread}`}`
              : `/#${what.session}`,
        },
        { to: [owners.of(person)] },
      );
    },
  });

  // Who in a thread hears of a new word in it: everyone who wrote in it,
  // Pi's replies counting for whoever sent the thread.
  const threadPeople = (thread: string): string[] =>
    store
      .all<{ author_user_id: string }>(
        "select distinct author_user_id from artifacts_comments where (id = ? or parent_id = ?) and author_user_id is not null",
        thread,
        thread,
      )
      .map(({ author_user_id }) => author_user_id);

  const view = async (
    artifact: Row,
    person: string,
  ): Promise<ArtifactView> => ({
    ...summary(artifact, person),
    history: versions(artifact.id).map((each): Version => ({
      number: each.number,
      name: each.name,
      size: each.size,
      author: each.author,
      by: byOf(each.author),
      note: each.note,
      createdAt: each.created_at,
      label: each.label,
      files: each.files,
    })),
    access: access(artifact, person),
    askable: "session" in listening(artifact, person),
    ownSession: "session" in structuring(artifact, person),
    shares: shares(artifact.id),
    pinned:
      store.get(
        "select 1 from artifacts_pins where user_id = ? and artifact_id = ?",
        person,
        artifact.id,
      ) !== undefined,
    doc: await docOf(artifact, person),
    ...(await usedSystem(artifact, versionOf(artifact), { person }).then(
      (used) => (used === undefined ? {} : { designSystem: used }),
    )),
  });

  // The latest changed, and the latest the person opened, so Recently
  // opened isn't cut by the cap on changes.
  const recent = (person: string | null): readonly Row[] =>
    store.all<Row>(
      "select * from artifacts_artifacts where id in (select id from artifacts_artifacts order by updated_at desc limit ?) or id in (select artifact_id from artifacts_opened where user_id = ? order by opened_at desc limit ?) order by updated_at desc, id desc",
      listed,
      person,
      listed,
    );

  const inSessions = (ids: readonly string[]): readonly Row[] =>
    ids.length === 0
      ? []
      : store.all<Row>(
          `select * from artifacts_artifacts where session_id in (${ids.map(() => "?").join(", ")}) order by updated_at desc, id desc limit ?`,
          ...ids,
          listed,
        );

  routes.get(
    "artifacts",
    {
      auth: "person",
      query: Type.Object({
        sessions: Type.Optional(Type.String({ maxLength: 20_000 })),
        // The Session whose Pi will read them: only what it reaches.
        for: Type.Optional(Type.String()),
      }),
    },
    ({ caller, query }) => {
      const person = caller.person.id;

      const reader =
        query.for === undefined ? undefined : sessions.get(query.for);

      if (
        query.for !== undefined &&
        (reader === undefined || !sessions.sees(reader.id, person))
      ) {
        throw new NotFound(`no Session ${query.for}`);
      }

      return {
        artifacts: (query.sessions === undefined
          ? recent(person)
          : inSessions(query.sessions.split(",").filter(Boolean))
        )
          .filter(
            (each) =>
              sees(each, person) &&
              (reader === undefined || reaches(reader, each)),
          )
          .map((each) => summary(each, person)),
      };
    },
  );

  // The viewer says opened=1, for the gallery's Recently opened; a chat
  // card reading it doesn't.
  routes.get(
    "artifacts/:id",
    {
      auth: "person",
      query: Type.Object({ opened: Type.Optional(Type.Literal("1")) }),
    },
    async ({ caller, params, query }) => {
      const artifact = theirs(params.id, caller);

      if (query.opened !== undefined) {
        store.run(
          "insert into artifacts_opened (user_id, artifact_id, opened_at) values (?, ?, ?) on conflict (user_id, artifact_id) do update set opened_at = excluded.opened_at",
          caller.person.id,
          artifact.id,
          clock.now(),
        );
      }

      return view(artifact, caller.person.id);
    },
  );

  // A link to one version's files for one person, until it expires: a
  // sandboxed page's own requests carry no cookie.
  const mac = (id: string, said: string): Buffer =>
    createHmac("sha256", grantKey).update(`${id}\n${said}`).digest();

  const grantFor = (id: string, number: number, person: string): string => {
    const until =
      Math.ceil((clock.now() + grantMs) / grantStepMs) * grantStepMs;

    const said = `${String(number)}.${String(until)}.${person}`;

    return `${said}.${mac(id, said).toString("base64url")}`;
  };

  const granted = (
    id: string,
    grant: string,
  ): {
    readonly artifact: Row;
    readonly found: VersionRow;
    readonly until: number;
  } => {
    const parts = grant.split(".");
    const signed = Buffer.from(parts.pop() ?? "", "base64url");
    const said = parts.join(".");
    const [number, until, ...person] = parts;
    const artifact = row(id);
    const expected = mac(id, said);

    if (
      signed.length !== expected.length ||
      !timingSafeEqual(signed, expected) ||
      Number(until) <= clock.now() ||
      artifact === undefined ||
      !sees(artifact, person.join("."))
    ) {
      throw new NotFound("This link to the artifact's files has expired.");
    }

    return {
      artifact,
      found: versionOf(artifact, Number(number)),
      until: Number(until),
    };
  };

  // A folder's page opens from where its files are, so what it links by
  // relative path loads beside it.
  routes.get(
    "artifacts/:id/view",
    { auth: "person", query: versionFile },
    async ({ caller, params, query }) => {
      const artifact = theirs(params.id, caller);
      const found = versionOf(artifact, query.v);

      const shown = shownOf(artifact.id, found);
      const page = fileOf(artifact.id, found, query.path ?? shown.page).path;

      if (found.files > 1) {
        const grant = grantFor(artifact.id, found.number, caller.person.id);

        return new Response(null, {
          status: 302,
          headers: {
            location: `files/${grant}/${page.split("/").map(encodeURIComponent).join("/")}`,
            "cache-control": "no-store",
          },
        });
      }

      return rendered(
        kindOf(found.name) ?? "html",
        found.name,
        await content(found),
        config.get().scriptHosts,
        { slides: shown.type === "slides" },
      );
    },
  );

  routes.get(
    "artifacts/:id/files/:grant/*path",
    { auth: "public", sandboxed: true },
    async ({ params }) => {
      const { artifact, found, until } = granted(params.id, params.grant);
      const file = fileOf(artifact.id, found, pathOf(params.path));
      const kept = await content({ number: found.number, hash: file.hash });
      const { scriptHosts } = config.get();

      const where = new URL(
        urls.public(`artifacts/${artifact.id}/files/${params.grant}`),
      );

      const base = `${where.host}${where.pathname}/`;

      const shown = shownOf(artifact.id, found);
      const boarded = shown.type === "canvas" && /\.html?$/i.test(file.path);

      const served =
        file.path === shown.page || boarded
          ? rendered(
              kindOf(file.path) ?? "html",
              file.path,
              kept,
              scriptHosts,
              {
                base,
                slides: shown.type === "slides",
                ...(boarded && { board: `${where.pathname}/` }),
              },
            )
          : previewAsset(file.path, kept, { scriptHosts, base });

      // Kept no longer than the link opens it.
      served.headers.set(
        "cache-control",
        `private, max-age=${String(Math.floor((until - clock.now()) / 1000))}`,
      );

      return served;
    },
  );

  // Each file of a version, and what it changed against the save before.
  routes.get(
    "artifacts/:id/files",
    { auth: "person", query: version },
    async ({ caller, params, query }): Promise<VersionFiles> => {
      const artifact = theirs(params.id, caller);
      const found = versionOf(artifact, query.v);

      const before = new Map(
        (found.number === 1 ? [] : filesOf(artifact.id, found.number - 1)).map(
          (each) => [each.path, each],
        ),
      );

      const text = async (file: FileRow): Promise<string> =>
        new TextDecoder().decode(
          await content({ number: found.number, hash: file.hash }),
        );

      const files = filesOf(artifact.id, found.number);

      return {
        entry: found.name,
        files: await Promise.all(
          files.map(async (file): Promise<VersionFile> => {
            const was = before.get(file.path);
            const shown = { path: file.path, size: file.size };

            if (was === undefined) {
              return { ...shown, change: "added", lines: null };
            }

            if (was.hash === file.hash) {
              return { ...shown, change: "same", lines: null };
            }

            const diff = textFile(file.path)
              ? lineDiff(await text(was), await text(file))
              : undefined;

            return {
              ...shown,
              change: "edited",
              lines:
                diff === undefined
                  ? null
                  : {
                      added: diff.filter(({ kind }) => kind === "added").length,
                      removed: diff.filter(({ kind }) => kind === "removed")
                        .length,
                    },
            };
          }),
        ),
        removed: [...before.keys()].filter(
          (path) => !files.some((file) => file.path === path),
        ),
        maxBytes: maxFileBytes(),
      };
    },
  );

  // One file of a version, or the whole version: a folder as a .zip.
  routes.get(
    "artifacts/:id/download",
    { auth: "person", query: versionFile },
    async ({ caller, params, query }) => {
      const artifact = theirs(params.id, caller);
      const found = versionOf(artifact, query.v);

      if (query.path !== undefined || found.files === 1) {
        const file = fileOf(artifact.id, found, query.path);

        return new Response(
          await content({ number: found.number, hash: file.hash }),
          {
            headers: {
              "content-type": "application/octet-stream",
              "content-disposition": attachment(
                file.path.split("/").at(-1) ?? file.path,
              ),
            },
          },
        );
      }

      const files = await Promise.all(
        filesOf(artifact.id, found.number).map(async (file) => ({
          path: file.path,
          bytes: await content({ number: found.number, hash: file.hash }),
        })),
      );

      return new Response(zip(files, new Date(found.created_at)), {
        headers: {
          "content-type": "application/zip",
          "content-disposition": attachment(`${artifact.title}.zip`),
        },
      });
    },
  );

  // A person's own version reaches the Session as a notice without a
  // turn, so Pi reads it before it next changes the artifact.
  const told = (artifact: Row, number: number, what: string): void => {
    if (artifact.session_id === null) {
      return;
    }

    sessions.send(artifact.session_id, {
      text: `${what} Read it with read_artifact before you change it.`,
      turn: false,
      notice: {
        kind: "artifact_version",
        data: { artifact: artifact.id, version: number },
      },
    });
  };

  // An earlier version becomes the newest, as a version of its own.
  routes.post(
    "artifacts/:id/restore",
    {
      auth: "person",
      body: Type.Object({ version: Type.Integer({ minimum: 1 }) }),
      changes: ["artifacts"],
    },
    ({ caller, params, body }) => {
      const artifact = theirs(params.id, caller);

      if (!steers(artifact, caller.person.id)) {
        throw new NotFound(`no artifact ${params.id}`);
      }

      const found = versionOf(artifact, body.version);

      const number = addVersion(
        artifact.id,
        savedOf(artifact.id, found),
        `user:${caller.person.id}`,
        lives(artifact)
          ? "restored an earlier text"
          : `restored version ${String(found.number)}`,
      );

      told(
        artifact,
        number,
        `${caller.person.name} restored version ${String(found.number)} of the artifact “${artifact.title}” (${artifact.id}) as version ${String(number)}.`,
      );

      return { version: number };
    },
  );

  // Pi can't change who opens an artifact: only people who steer it.
  routes.put(
    "artifacts/:id/shares",
    {
      auth: "person",
      body: Type.Object({
        shares: Type.Array(
          Type.Object({
            name: Type.String({ minLength: 1 }),
            role: StringEnum(["view", "comment"]),
          }),
          { maxItems: 200 },
        ),
      }),
      changes: ["artifacts"],
    },
    ({ caller, params, body }) => {
      const artifact = theirs(params.id, caller);

      if (!steers(artifact, caller.person.id)) {
        throw new NotFound(`no artifact ${params.id}`);
      }

      const already = shares(artifact.id).map(({ userId }) => userId);

      const named = body.shares.map(({ name, role }) => {
        const id = personNamed(name, already);

        if (id === undefined) {
          throw new BadRequest(`no one is called ${name}`);
        }

        return { id, role };
      });

      store.transaction(() => {
        store.run(
          "delete from artifacts_shares where artifact_id = ?",
          artifact.id,
        );

        for (const { id, role } of named) {
          store.run(
            "insert or replace into artifacts_shares (artifact_id, user_id, role) values (?, ?, ?)",
            artifact.id,
            id,
            role,
          );
        }
      });

      for (const { user_id } of store.all<{ user_id: string }>(
        "select user_id from artifacts_reviewers where artifact_id = ?",
        artifact.id,
      )) {
        if (!sees(artifact, user_id)) {
          store.run(
            "delete from artifacts_reviewers where artifact_id = ? and user_id = ?",
            artifact.id,
            user_id,
          );
        }
      }

      return { shares: shares(artifact.id) };
    },
  );

  // Someone who steers a living doc names its newest save as a version,
  // such as Sent to legal (ADR 0082).
  routes.post(
    "artifacts/:id/label",
    {
      auth: "person",
      body: Type.Object({
        label: Type.String({ minLength: 1, maxLength: 80 }),
        base: Type.Optional(Type.Integer()),
      }),
      changes: ["artifacts"],
    },
    ({ caller, params, body }) => {
      const artifact = steered(params.id, caller);
      const head = versionOf(artifact);
      const label = body.label.trim();

      if (!lives(artifact)) {
        throw new BadRequest("only a Markdown doc's edits are named");
      }

      onShown(body.base, head);

      if (label === "") {
        throw new BadRequest("name the version");
      }

      if (head.label !== null) {
        throw new HttpError(
          409,
          `the latest edit is already a version: ${head.label}`,
          "named",
        );
      }

      store.run(
        "update artifacts_versions set label = ? where artifact_id = ? and number = ?",
        label,
        artifact.id,
        head.number,
      );

      return { label };
    },
  );

  routes.put(
    "artifacts/:id/doc",
    {
      auth: "person",
      body: Type.Object({
        type: Type.Union([StringEnum(docTypes), Type.Null()]),
      }),
      changes: ["artifacts"],
    },
    ({ caller, params, body }) => {
      const artifact = steered(params.id, caller);

      store.run(
        "update artifacts_artifacts set doc_type = ? where id = ?",
        body.type ?? "none",
        artifact.id,
      );

      return { type: body.type };
    },
  );

  // A decision record is decided on one of its options, and Pi, asked
  // in a thread, writes its Decision section. Without a Pi to ask, or
  // told not to ask, the text decided is the version. Deciding again
  // while Pi writes asks again in the same thread.
  routes.put(
    "artifacts/:id/status",
    {
      auth: "person",
      body: Type.Object({
        status: StringEnum(docStatuses),
        option: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
        // false makes the text as it is the version decided, without
        // asking Pi.
        ask: Type.Optional(Type.Boolean()),
        base: Type.Optional(Type.Integer()),
      }),
      changes: ["artifacts"],
    },
    async ({ caller, params, body }) => {
      const artifact = steered(params.id, caller);
      const { number: read } = versionOf(artifact);
      const decision = (await docOf(artifact, null))?.decision;
      const latest = versionOf(artifact);

      if (body.status === "decided") {
        onShown(body.base ?? read, latest);
      }

      const options = decision?.options ?? [];

      const kept = decision?.chosen ?? undefined;

      const chosen =
        options.find(({ key }) => key === body.option) ??
        (kept?.key === body.option ? kept : undefined);

      const deciding = body.status === "decided" && decision !== undefined;

      if (body.option !== undefined && !deciding) {
        throw new BadRequest("only a decision record is decided on an option");
      }

      if (deciding && chosen === undefined) {
        throw new BadRequest(
          `name the option it's decided on: ${options.map(({ key }) => key).join(", ")}`,
        );
      }

      const listens = listening(artifact, caller.person.id);
      const sent = decisionThread(artifact);
      const open = sent?.resolved_at === null ? sent : undefined;

      const asking =
        chosen !== undefined && body.ask !== false && "session" in listens;

      const said = `Decided: ${chosen === undefined ? "" : optionName(chosen)}. Write the Decision section from it, the votes and the discussion, publish it, and resolve this thread.`;

      const asked = asking ? (open?.id ?? Bun.randomUUIDv7()) : null;

      store.transaction(() => {
        if (asked !== null) {
          store.run(
            "insert into artifacts_comments (id, artifact_id, version, parent_id, author_user_id, kind, body, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
            open === undefined ? asked : Bun.randomUUIDv7(),
            artifact.id,
            latest.number,
            open?.id ?? null,
            caller.person.id,
            open === undefined ? "decision" : "comment",
            said,
            clock.now(),
          );
        } else if (open !== undefined) {
          store.run(
            "update artifacts_comments set resolved_at = ? where id = ?",
            clock.now(),
            open.id,
          );
        }

        store.run(
          "update artifacts_artifacts set doc_status = ?, decided_option = ?, decided_title = ?, decision_thread_id = ?, decided_save = ? where id = ?",
          body.status,
          chosen?.key ?? null,
          chosen?.title ?? null,
          asked,
          asked === null && body.status === "decided" ? latest.number : null,
          artifact.id,
        );
      });

      if (asked !== null && "session" in listens) {
        ask(listens.session, [thread(artifact, asked)], caller.person.id);
      } else if (body.status === "decided") {
        mark(artifact, "Decided", caller.person.name);
      }

      return { status: body.status };
    },
  );

  // Its people vote while it's open, for an option it has now or to
  // abstain with null.
  routes.put(
    "artifacts/:id/vote",
    {
      auth: "person",
      body: Type.Object({
        option: Type.Union([
          Type.String({ minLength: 1, maxLength: 200 }),
          Type.Null(),
        ]),
      }),
      changes: ["artifacts"],
    },
    async ({ caller, params, body }) => {
      const artifact = theirs(params.id, caller);
      const doc = await docOf(artifact, caller.person.id);
      const options = doc?.decision?.options ?? [];

      if (options.length === 0) {
        throw new BadRequest("only a decision record's options take votes");
      }

      if (!voter(artifact, caller.person.id)) {
        throw new Forbidden(
          "You can view this decision record but not vote on it.",
        );
      }

      if (doc?.status === "decided") {
        throw new HttpError(
          409,
          "It's decided, so the votes are in.",
          "decided",
        );
      }

      if (
        body.option !== null &&
        !options.some(({ key }) => key === body.option)
      ) {
        throw new BadRequest(
          `vote for one of its options: ${options.map(({ key }) => key).join(", ")}`,
        );
      }

      store.run(
        "insert into artifacts_votes (artifact_id, user_id, option, voted_at) values (?, ?, ?, ?) on conflict (artifact_id, user_id) do update set option = excluded.option, voted_at = excluded.voted_at",
        artifact.id,
        caller.person.id,
        body.option,
        clock.now(),
      );

      return { option: body.option };
    },
  );

  // Asking for review moves a draft to In review. A reviewer kept on
  // keeps their verdict.
  routes.put(
    "artifacts/:id/reviewers",
    {
      auth: "person",
      body: Type.Object({
        reviewers: Type.Array(Type.String({ minLength: 1 }), {
          maxItems: 50,
        }),
      }),
      changes: ["artifacts"],
    },
    async ({ caller, params, body }) => {
      const artifact = steered(params.id, caller);

      const already = reviewersOf(artifact).map(({ user_id }) => user_id);

      const named = body.reviewers.map((name) => {
        const id = personNamed(name, already);

        if (id === undefined || !sees(artifact, id)) {
          throw new BadRequest(`${name} can't see this artifact`);
        }

        return id;
      });

      const doc = await docOf(artifact, caller.person.id);

      const before = new Set(
        reviewersOf(artifact).map(({ user_id }) => user_id),
      );

      store.transaction(() => {
        store.run(
          `delete from artifacts_reviewers where artifact_id = ? and user_id not in (${named.map(() => "?").join(", ")})`,
          artifact.id,
          ...named,
        );

        for (const each of named) {
          store.run(
            "insert or ignore into artifacts_reviewers (artifact_id, user_id, added_at) values (?, ?, ?)",
            artifact.id,
            each,
            clock.now(),
          );
        }

        if (named.length > 0 && doc?.status === "draft") {
          store.run(
            "update artifacts_artifacts set doc_status = 'review' where id = ?",
            artifact.id,
          );
        }
      });

      activity.tell(
        artifact.id,
        new Map(
          named
            .filter((each) => !before.has(each))
            .map((each) => [each, "review"]),
        ),
        { comment: null, actor: caller.person.id },
      );

      return { reviewers: named.length };
    },
  );

  routes.put(
    "artifacts/:id/review",
    {
      auth: "person",
      body: Type.Object({
        verdict: StringEnum(["approved", "changes"]),
        base: Type.Optional(Type.Integer()),
      }),
      changes: ["artifacts"],
    },
    ({ caller, params, body }) => {
      const artifact = theirs(params.id, caller);

      onShown(body.base, versionOf(artifact));

      const changed = store.run(
        "update artifacts_reviewers set verdict = ? where artifact_id = ? and user_id = ?",
        body.verdict,
        artifact.id,
        caller.person.id,
      );

      if (changed.changes === 0) {
        throw new Forbidden("only its reviewers review it");
      }

      if (body.verdict === "approved") {
        mark(artifact, "Approved", caller.person.name);
      }

      return { verdict: body.verdict };
    },
  );

  routes.delete(
    "artifacts/:id",
    { auth: "person", changes: ["artifacts"] },
    async ({ caller, params }) => {
      const artifact = theirs(params.id, caller);

      if (!steers(artifact, caller.person.id)) {
        throw new NotFound(`no artifact ${params.id}`);
      }

      const hashes = store
        .all<{ hash: string }>(
          "select distinct hash from artifacts_files where artifact_id = ?",
          artifact.id,
        )
        .map(({ hash }) => hash);

      store.run("delete from artifacts_artifacts where id = ?", artifact.id);

      for (const hash of hashes) {
        if (
          store.get(
            "select 1 from artifacts_files where hash = ? limit 1",
            hash,
          ) === undefined
        ) {
          await blobs.remove(hash);
        }
      }

      return { deleted: artifact.id };
    },
  );

  const reactionsOf = (
    artifact: string,
    reader: string | null,
  ): ReadonlyMap<string, readonly Reaction[]> => {
    const found = new Map<string, Reaction[]>();

    for (const { comment_id, user_id, emoji } of store.all<{
      comment_id: string;
      user_id: string;
      emoji: Reaction["emoji"];
    }>(
      "select r.comment_id, r.user_id, r.emoji from artifacts_reactions r join artifacts_comments c on c.id = r.comment_id where c.artifact_id = ? order by r.created_at, r.user_id",
      artifact,
    )) {
      const on = found.get(comment_id) ?? [];
      const at = on.findIndex((each) => each.emoji === emoji);
      const was = on[at] ?? { emoji, people: [], mine: false };

      const next = {
        emoji,
        people: [...was.people, personName(user_id, reader)],
        mine: was.mine || user_id === reader,
      };

      if (at < 0) {
        on.push(next);
      } else {
        on[at] = next;
      }

      found.set(comment_id, on);
    }

    for (const on of found.values()) {
      on.sort(
        (a, b) =>
          reactionEmoji.indexOf(a.emoji) - reactionEmoji.indexOf(b.emoji),
      );
    }

    return found;
  };

  const suggestionsOf = (
    artifact: string,
    reader: string | null,
  ): ReadonlyMap<string, Suggestion> =>
    new Map(
      store
        .all<SuggestionRow>(
          "select s.* from artifacts_suggestions s join artifacts_comments c on c.id = s.comment_id where c.artifact_id = ?",
          artifact,
        )
        .map((each) => [
          each.comment_id,
          {
            find: each.find,
            replace: each.replace,
            version: each.version,
            state: each.state,
            by:
              each.decided_by_user_id === null
                ? null
                : personName(each.decided_by_user_id, reader),
            saved: each.saved,
          },
        ]),
    );

  const toComment = (
    each: CommentRow,
    reader: string | null,
    reactions: ReadonlyMap<string, readonly Reaction[]> = new Map(),
    suggestions: ReadonlyMap<string, Suggestion> = new Map(),
    steering = false,
  ): Comment => ({
    id: each.id,
    kind: each.kind,
    version: each.version,
    parent: each.parent_id,
    author: personName(each.author_user_id, reader),
    byPi: each.by_pi === 1,
    quote: each.quote,
    element: each.element,
    file: each.file,
    body: each.body,
    sentBy:
      each.sent_to_pi === 1 ? personName(each.sent_by_user_id, reader) : null,
    resolved: each.resolved_at !== null,
    resolvedByPi: each.resolved_by_pi === 1,
    createdAt: each.created_at,
    reactions: reactions.get(each.id) ?? [],
    suggestion: suggestions.get(each.id) ?? null,
    deletable: steering || (each.by_pi === 0 && each.author_user_id === reader),
  });

  const comments = (id: string, reader: string | null): readonly Comment[] => {
    const reactions = reactionsOf(id, reader);
    const suggestions = suggestionsOf(id, reader);
    const artifact = row(id);

    const steering =
      reader !== null && artifact !== undefined && steers(artifact, reader);

    return store
      .all<CommentRow>(
        "select * from artifacts_comments where artifact_id = ? order by created_at, id",
        id,
      )
      .map((each) => toComment(each, reader, reactions, suggestions, steering));
  };

  const thread = (artifact: Row, id: string): CommentRow => {
    const found = store.get<CommentRow>(
      "select * from artifacts_comments where id = ? and artifact_id = ? and parent_id is null",
      id,
      artifact.id,
    );

    if (found === undefined) {
      throw new NotFound(`no comment thread ${id}`);
    }

    return found;
  };

  const listener = (artifact: Row, person: string): string => {
    const found = listening(artifact, person);

    if ("refused" in found) {
      throw found.refused;
    }

    return found.session;
  };

  // Threads sent to Pi that it hasn't heard of yet, as a busy Session
  // hears them once it settles.
  const untold = (sessionId: string) =>
    store.all<CommentRow & { title: string }>(
      `select c.*, a.title from artifacts_comments c
         join artifacts_artifacts a on a.id = c.artifact_id
         where a.session_id = ? and c.parent_id is null and c.sent_to_pi = 1
           and c.resolved_at is null and c.told_at is null
         order by c.asked_at, c.id`,
      sessionId,
    );

  // Names every thread asked since its last notice in one notice, so Pi
  // takes them in one turn. The thread text stays out of it.
  const tell = (sessionId: string): void => {
    if (sessions.get(sessionId)?.archivedAt !== null) {
      return;
    }

    const waiting = untold(sessionId);

    if (waiting.length === 0) {
      return;
    }

    const batch = Bun.randomUUIDv7();

    const sent = sessions.send(sessionId, {
      text: noticeText(waiting, (person) => personName(person, null)),
      turn: true,
      notice: { kind: "artifact_comments", data: { batch } },
    });

    if (sent === "gone") {
      log("comment threads not told", { session: sessionId });

      return;
    }

    const now = clock.now();

    store.transaction(() => {
      store.run(
        "insert into artifacts_batches (id, session_id, created_at) values (?, ?, ?)",
        batch,
        sessionId,
        now,
      );

      for (const each of waiting) {
        store.run(
          "update artifacts_comments set told_at = ? where id = ?",
          now,
          each.id,
        );

        store.run(
          "insert into artifacts_batch_threads (batch_id, thread_id, sent_by_user_id) values (?, ?, ?)",
          batch,
          each.id,
          each.sent_by_user_id,
        );
      }
    });

    routes.topic("artifacts");
  };

  // A busy Session hears once it settles, so threads sent during a turn
  // make one more turn, not one each.
  const ask = (
    sessionId: string,
    threads: readonly CommentRow[],
    person: string,
  ): void => {
    store.transaction(() => {
      for (const each of threads) {
        store.run(
          "update artifacts_comments set sent_to_pi = 1, sent_by_user_id = ?, asked_at = ?, told_at = null, read_at = null where id = ?",
          person,
          clock.now(),
          each.id,
        );
      }
    });

    const status = sessions.get(sessionId)?.status;

    if (status !== undefined && !isBusy(status)) {
      tell(sessionId);
    }
  };

  events.on("SessionStateChanged", ({ session }) => {
    if (!isBusy(session.status)) {
      tell(session.id);
    }
  });

  events.on("SessionUnarchived", ({ session }) => {
    tell(session.id);
  });

  // The people a comment names with @, by their username or whole name:
  // the longest that fits, so @Ana Silva isn't also @Ana.
  const mentioned = (text: string): string[] => {
    let left = text;

    const handles = people
      .list()
      .flatMap((each) =>
        [each.username, each.name].flatMap((handle) =>
          handle === undefined ? [] : [{ id: each.id, handle }],
        ),
      )
      .sort((one, other) => other.handle.length - one.handle.length);

    const found = handles.filter(({ handle }) => {
      const named = new RegExp(
        `(^|\\s)@${handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-]|[./]\\w)`,
        "gi",
      );

      const hit = named.test(left);

      left = left.replace(named, "$1");

      return hit;
    });

    return [...new Set(found.map(({ id }) => id))];
  };

  // Whoever someone names in team work hears of it, as on an artifact.
  events.on("TeamMessage", ({ session, actor, text }) => {
    if (actor.startsWith("user:")) {
      activity.mention(session.id, mentioned(text), {
        actor: actor.slice("user:".length),
        text,
      });

      routes.topic("artifacts");
    }
  });

  routes.get(
    "artifacts/:id/comments",
    { auth: "person" },
    ({ caller, params }) => ({
      comments: comments(theirs(params.id, caller).id, caller.person.id),
    }),
  );

  // A thread sent to Pi stays with it: a later reply from someone who
  // can act in the Session reaches Pi too, until the thread is resolved.
  // Without a Session to listen, people still discuss.
  routes.post(
    "artifacts/:id/comments",
    {
      auth: "person",
      body: Type.Object({
        version: Type.Integer({ minimum: 1 }),
        body: Type.String({ minLength: 1, maxLength: 10_000 }),
        quote: Type.Optional(Type.String({ maxLength: 2000 })),
        element: Type.Optional(Type.String({ maxLength: 4000 })),
        file: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
        kind: Type.Optional(
          Type.Union([
            Type.Literal("comment"),
            Type.Literal("question"),
            Type.Literal("decision"),
            Type.Literal("suggestion"),
          ]),
        ),
        parent: Type.Optional(Type.String({ minLength: 1 })),
        toPi: Type.Boolean(),
      }),
      changes: ["artifacts"],
    },
    async ({ caller, params, body }) => {
      const artifact = commenter(params.id, caller);
      const found = versionOf(artifact, body.version);

      const parent =
        body.parent === undefined ? undefined : thread(artifact, body.parent);

      if (body.toPi && parent !== undefined && parent.resolved_at !== null) {
        throw new BadRequest("Reopen a resolved thread before sending it.");
      }

      if (body.element !== undefined && body.quote === undefined) {
        throw new BadRequest("Name the element in quote.");
      }

      await onFile(artifact, found, body.file);

      const open = parent === undefined || parent.resolved_at === null;

      // Pi hears replies to its own threads as to ones sent to it.
      const follows = (parent?.sent_to_pi === 1 || parent?.by_pi === 1) && open;

      const listens = listening(artifact, caller.person.id);

      if (body.toPi && "refused" in listens) {
        throw listens.refused;
      }

      // Writing @pi asks Pi in an open thread, for people who can; for
      // others it's a word.
      const named = open && /(^|\s)@pi(?![\w-])/i.test(body.body);

      const toSession =
        (body.toPi || named || follows) && "session" in listens
          ? listens.session
          : undefined;

      const id = Bun.randomUUIDv7();

      store.run(
        "insert into artifacts_comments (id, artifact_id, version, parent_id, author_user_id, kind, quote, element, file, body, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        artifact.id,
        found.number,
        parent?.id ?? null,
        caller.person.id,
        // A reply is part of its thread: only the thread sits somewhere.
        parent === undefined ? (body.kind ?? "comment") : "comment",
        parent === undefined ? (body.quote ?? "") : "",
        parent === undefined ? (body.element ?? "") : "",
        parent === undefined ? (body.file ?? "") : parent.file,
        body.body,
        clock.now(),
      );

      if (toSession !== undefined) {
        ask(toSession, [parent ?? thread(artifact, id)], caller.person.id);
      }

      const to = new Map<string, ActivityKind>();

      if (artifact.owner_user_id !== null) {
        to.set(artifact.owner_user_id, "comment");
      }

      for (const each of parent === undefined ? [] : threadPeople(parent.id)) {
        to.set(each, "reply");
      }

      for (const each of mentioned(body.body)) {
        to.set(each, "mention");
      }

      activity.tell(artifact.id, to, {
        comment: id,
        actor: caller.person.id,
      });

      return { id, sentToPi: toSession !== undefined };
    },
  );

  // A thread goes with its replies.
  routes.delete(
    "artifacts/:id/comments/:comment",
    { auth: "person", changes: ["artifacts"] },
    ({ caller, params }) => {
      const artifact = commenter(params.id, caller);

      const found = store.get<CommentRow>(
        "select * from artifacts_comments where id = ? and artifact_id = ?",
        params.comment,
        artifact.id,
      );

      if (found === undefined) {
        throw new NotFound(`no comment ${params.comment}`);
      }

      const own =
        found.by_pi === 0 && found.author_user_id === caller.person.id;

      if (!own && !steers(artifact, caller.person.id)) {
        throw new Forbidden(
          "Only its author and people who can act in its Session delete a comment.",
        );
      }

      store.run("delete from artifacts_comments where id = ?", found.id);

      return { deleted: found.id };
    },
  );

  routes.put(
    "artifacts/:id/comments/:comment/reactions",
    {
      auth: "person",
      body: Type.Object({
        emoji: Type.Union(reactionEmoji.map((each) => Type.Literal(each))),
        on: Type.Boolean(),
      }),
      changes: ["artifacts"],
    },
    ({ caller, params, body }) => {
      const artifact = commenter(params.id, caller);

      const found = store.get<{ id: string }>(
        "select id from artifacts_comments where id = ? and artifact_id = ?",
        params.comment,
        artifact.id,
      );

      if (found === undefined) {
        throw new NotFound(`no comment ${params.comment}`);
      }

      if (body.on) {
        store.run(
          "insert or ignore into artifacts_reactions (comment_id, user_id, emoji, created_at) values (?, ?, ?, ?)",
          found.id,
          caller.person.id,
          body.emoji,
          clock.now(),
        );
      } else {
        store.run(
          "delete from artifacts_reactions where comment_id = ? and user_id = ? and emoji = ?",
          found.id,
          caller.person.id,
          body.emoji,
        );
      }

      return { reacted: body.on };
    },
  );

  // Accepting saves a version under the person, so only people who steer
  // the Session decide, and only while the passage is still there.
  routes.put(
    "artifacts/:id/comments/:comment/suggestion",
    {
      auth: "person",
      body: Type.Object({ accept: Type.Boolean() }),
      changes: ["artifacts"],
    },
    async ({ caller, params, body }) => {
      const artifact = theirs(params.id, caller);

      const found = store.get<SuggestionRow & { thread: string }>(
        "select s.*, c.parent_id as thread from artifacts_suggestions s join artifacts_comments c on c.id = s.comment_id where s.comment_id = ? and c.artifact_id = ?",
        params.comment,
        artifact.id,
      );

      if (found === undefined) {
        throw new NotFound(`no suggested edit ${params.comment}`);
      }

      if (!steers(artifact, caller.person.id)) {
        throw new Forbidden(
          "Only people who steer its Session accept or reject an edit.",
        );
      }

      const open = (): void => {
        const state = store.get<{ state: string }>(
          "select state from artifacts_suggestions where comment_id = ?",
          found.comment_id,
        )?.state;

        if (state !== "open") {
          throw new HttpError(
            409,
            `This edit was ${String(state)} already.`,
            "decided",
          );
        }
      };

      open();

      if (!body.accept) {
        store.run(
          "update artifacts_suggestions set state = 'rejected', decided_by_user_id = ? where comment_id = ?",
          caller.person.id,
          found.comment_id,
        );

        return { version: null };
      }

      const latest = versionOf(artifact);

      if (kindOf(latest.name) !== "markdown") {
        throw new HttpError(
          409,
          `Version ${String(latest.number)} isn't Markdown, so the edit can't be applied.`,
          "changed",
        );
      }

      const text = new TextDecoder().decode(await content(latest));

      if (occurrences(text, found.find) !== 1) {
        throw new HttpError(
          409,
          `The text Pi suggested changing isn't in version ${String(latest.number)} anymore.`,
          "changed",
        );
      }

      const at = text.indexOf(found.find);

      const stored = await blobs.put(
        new TextEncoder().encode(
          text.slice(0, at) +
            found.replace +
            text.slice(at + found.find.length),
        ),
      );

      // Checked again after storing, as Pi or a person may have saved or
      // decided meanwhile.
      open();

      onLatest(
        latest.number,
        versionOf(artifact),
        () =>
          "A new version was saved while this edit was accepted. Try again.",
      );

      const number = addVersion(
        artifact.id,
        withEntry(artifact.id, latest, stored),
        `user:${caller.person.id}`,
        "accepted Pi's suggested edit",
      );

      store.run(
        "update artifacts_suggestions set state = 'accepted', decided_by_user_id = ?, saved = ? where comment_id = ?",
        caller.person.id,
        number,
        found.comment_id,
      );

      told(
        artifact,
        number,
        `${caller.person.name} accepted your suggested edit in thread ${found.thread} as version ${String(number)} of the artifact “${artifact.title}” (${artifact.id}).`,
      );

      return { version: number };
    },
  );

  // Who a comment can mention: everyone else who can see the artifact.
  routes.get(
    "artifacts/:id/people",
    { auth: "person" },
    ({ caller, params }) => {
      const artifact = theirs(params.id, caller);

      return {
        people: people
          .list()
          .filter(
            (each) => each.id !== caller.person.id && sees(artifact, each.id),
          )
          .map((each) => each.username ?? each.name)
          .sort((a, b) => a.localeCompare(b)),
      };
    },
  );

  const looking = presences({
    clock,
    timer,
    changed: (artifact) => {
      routes.topic(`presence-${artifact}`);
    },
  });

  routes.get(
    "artifacts/:id/presence",
    { auth: "person" },
    ({ caller, params }) => {
      const artifact = theirs(params.id, caller);

      return {
        people: looking
          .list(artifact.id)
          .filter(
            ({ person }) =>
              person !== caller.person.id && sees(artifact, person),
          )
          .map(({ person, typing, following }) => ({
            name: personName(person, null),
            typing,
            ...(following && { following }),
          })),
      };
    },
  );

  routes.post(
    "artifacts/:id/presence",
    {
      auth: "person",
      body: Type.Object({
        page: Type.String({ minLength: 1, maxLength: 64 }),
        here: Type.Boolean(),
        typing: Type.Optional(
          Type.Union([
            Type.String({ minLength: 1, maxLength: 100 }),
            Type.Null(),
          ]),
        ),
        following: Type.Optional(Type.Boolean()),
      }),
    },
    ({ caller, params, body }) => {
      // Typing is where a reply is coming, so only for people who reply.
      const { typing } = body;
      const replying = typeof typing === "string";
      const artifact = (replying ? commenter : theirs)(params.id, caller);

      if (typeof typing === "string") {
        thread(artifact, typing);
      }

      looking.beat(artifact.id, caller.person.id, body);

      return { here: body.here };
    },
  );

  const presented = presentations({
    clock,
    timer,
    changed: (artifact) => {
      routes.topic(`presence-${artifact}`);
    },
  });

  const presentingOf = (artifact: Row, viewer: string) => {
    const found = presented.get(artifact.id);

    if (found !== undefined && access(artifact, found.person) === "view") {
      presented.drop(artifact.id);

      return { presenting: null };
    }

    return {
      presenting:
        found === undefined
          ? null
          : {
              by: personName(found.person, null),
              yours: found.person === viewer,
              version: found.version,
              slide: found.slide,
              step: found.step,
              blank: found.blank,
              since: found.since,
            },
    };
  };

  routes.get(
    "artifacts/:id/presenting",
    { auth: "person" },
    ({ caller, params }) =>
      presentingOf(theirs(params.id, caller), caller.person.id),
  );

  routes.put(
    "artifacts/:id/presenting",
    {
      auth: "person",
      body: Type.Object({
        page: Type.String({ minLength: 1, maxLength: 64 }),
        version: Type.Integer({ minimum: 1 }),
        slide: Type.Integer({ minimum: 0, maximum: maxSlides }),
        step: Type.Integer({ minimum: 0, maximum: maxSlides }),
        blank: Type.Boolean(),
        // Starting, which takes over from the person's other page, or
        // from anyone for whoever steers the deck.
        over: Type.Optional(Type.Boolean()),
      }),
    },
    ({ caller, params, body: { over, ...shown } }) => {
      const artifact = commenter(params.id, caller);

      if (
        shownOf(artifact.id, versionOf(artifact, shown.version)).type !==
        "slides"
      ) {
        throw new BadRequest("Only a deck is presented.");
      }

      const now = presentingOf(artifact, caller.person.id).presenting;

      if (
        !presented.move(
          artifact.id,
          { person: caller.person.id, ...shown },
          over === true &&
            (now?.yours === true || steers(artifact, caller.person.id)),
        )
      ) {
        throw new HttpError(
          409,
          `${now?.by ?? "Someone"} is presenting it.`,
          "presenting",
        );
      }

      return presentingOf(artifact, caller.person.id);
    },
  );

  routes.delete(
    "artifacts/:id/presenting",
    {
      auth: "person",
      query: Type.Object({
        page: Type.String({ minLength: 1, maxLength: 64 }),
      }),
    },
    ({ caller, params, query }) => {
      const artifact = commenter(params.id, caller);

      presented.end(artifact.id, {
        person: caller.person.id,
        page: query.page,
      });

      return presentingOf(artifact, caller.person.id);
    },
  );

  // Hands several threads over at once, so Pi makes one version for all.
  routes.post(
    "artifacts/:id/comments/send",
    {
      auth: "person",
      body: Type.Object({
        threads: Type.Array(Type.String({ minLength: 1 }), {
          minItems: 1,
          maxItems: 100,
        }),
        // For threads Pi heard of but didn't deal with, such as when its
        // turn failed.
        again: Type.Optional(Type.Boolean()),
      }),
      changes: ["artifacts"],
    },
    ({ caller, params, body }) => {
      const artifact = commenter(params.id, caller);
      const toSession = listener(artifact, caller.person.id);

      const threads = [...new Set(body.threads)].map((id) =>
        thread(artifact, id),
      );

      if (threads.some((each) => each.resolved_at !== null)) {
        throw new BadRequest("Reopen a resolved thread before sending it.");
      }

      // Pi already has the threads it was sent, so a repeat sends nothing.
      const fresh = threads.filter(
        (each) =>
          each.sent_to_pi === 0 ||
          (body.again === true && each.told_at !== null),
      );

      if (fresh.length > 0) {
        ask(toSession, fresh, caller.person.id);
      }

      return { sent: fresh.length };
    },
  );

  routes.post(
    "artifacts/:id/comments/:comment/resolve",
    {
      auth: "person",
      body: Type.Object({ resolved: Type.Boolean() }),
      changes: ["artifacts"],
    },
    ({ caller, params, body }) => {
      const artifact = commenter(params.id, caller);

      store.run(
        "update artifacts_comments set resolved_at = ?, resolved_by_pi = 0 where id = ? and artifact_id = ?",
        body.resolved ? clock.now() : null,
        params.comment,
        artifact.id,
      );

      const resolved = store.get<CommentRow>(
        "select * from artifacts_comments where id = ? and artifact_id = ?",
        params.comment,
        artifact.id,
      );

      if (body.resolved && resolved !== undefined) {
        resolvedDecision(resolved, false);
      }

      return { resolved: body.resolved };
    },
  );

  routes.get(
    "comment-batches/:id",
    { auth: "person" },
    ({ caller, params }): Batch => {
      const batch = store.get<{ session_id: string }>(
        "select session_id from artifacts_batches where id = ?",
        params.id,
      );

      if (
        batch === undefined ||
        !sessions.sees(batch.session_id, caller.person.id)
      ) {
        throw new NotFound(`no comment batch ${params.id}`);
      }

      const rows = store.all<
        CommentRow & { sender: string | null; title: string }
      >(
        `select c.*, t.sent_by_user_id as sender, a.title from artifacts_batch_threads t
           join artifacts_comments c on c.id = t.thread_id
           join artifacts_artifacts a on a.id = c.artifact_id
           where t.batch_id = ? order by c.created_at, c.id`,
        params.id,
      );

      return {
        senders: [...new Set(rows.map(({ sender }) => sender))].map((sender) =>
          personName(sender, caller.person.id),
        ),
        threads: rows.map((each) => ({
          artifact: each.artifact_id,
          title: each.title,
          comment: toComment(each, caller.person.id),
        })),
      };
    },
  );

  // A person's edit of a Markdown artifact is a version of its own. One
  // built on an older version than the latest is refused, so they choose.
  routes.post(
    "artifacts/:id/versions",
    {
      auth: "person",
      body: Type.Object({
        text: Type.String({ maxLength: 5_000_000 }),
        base: Type.Optional(Type.Integer({ minimum: 1 })),
      }),
      changes: ["artifacts"],
    },
    async ({ caller, params, body }) => {
      const artifact = theirs(params.id, caller);

      if (!steers(artifact, caller.person.id)) {
        throw new Forbidden(
          "Only people who steer its Session edit an artifact.",
        );
      }

      // Checked again after storing the text, as Pi may publish meanwhile.
      const editable = (): VersionRow => {
        const latest = versionOf(artifact);

        if (kindOf(latest.name) !== "markdown") {
          throw new BadRequest("Only Markdown artifacts are edited here.");
        }

        onLatest(
          body.base,
          latest,
          () =>
            `${latest.author === `user:${caller.person.id}` ? "You" : byOf(latest.author)} ${lives(artifact) ? "saved an edit" : `saved version ${String(latest.number)}`} while you were editing.`,
        );

        return latest;
      };

      editable();

      const stored = await blobs.put(new TextEncoder().encode(body.text));
      const latest = editable();

      const number = addVersion(
        artifact.id,
        withEntry(artifact.id, latest, stored),
        `user:${caller.person.id}`,
        "edited by hand",
      );

      told(
        artifact,
        number,
        `${caller.person.name} saved version ${String(number)} of the artifact “${artifact.title}” (${artifact.id}).`,
      );

      return { version: number };
    },
  );

  // A file of a Session the person steers, such as one of its outputs,
  // becomes an artifact of that Session; its bytes are uploaded here.
  routes.post(
    "artifacts",
    {
      auth: "person",
      body: Type.Object({
        session: Type.String({ minLength: 1 }),
        name: Type.String({ minLength: 1, maxLength: 255 }),
        hash: Type.String({ pattern: blobHash.source }),
        title: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
      }),
      changes: ["artifacts"],
    },
    async ({ caller, body }): Promise<Published> => {
      const session = sessions.get(body.session);

      if (
        session === undefined ||
        !sessions.sees(session.id, caller.person.id)
      ) {
        throw new NotFound(`no Session ${body.session}`);
      }

      if (!sessions.steers(session.id, caller.person.id)) {
        throw new Forbidden(
          "Only people who steer this Session publish its files",
        );
      }

      const saved = await publishable(body.name, body.hash);

      // The same file published again is a version of the same artifact.
      const before = store.get<Row>(
        "select a.* from artifacts_artifacts a join artifacts_versions v on v.artifact_id = a.id where a.session_id = ? and v.name = ? and v.number = (select max(number) from artifacts_versions where artifact_id = a.id) and (select count(*) from artifacts_files f where f.artifact_id = a.id and f.number = v.number) = 1 order by a.updated_at desc limit 1",
        session.id,
        body.name,
      );

      if (before !== undefined) {
        const latest = versionOf(before);
        const kind = kindOf(body.name) ?? "html";

        if (latest.hash === body.hash) {
          return {
            id: before.id,
            title: before.title,
            version: latest.number,
            kind,
          };
        }

        const number = addVersion(
          before.id,
          saved,
          `user:${caller.person.id}`,
          "published from a file",
        );

        told(
          before,
          number,
          `${caller.person.name} published ${body.name} again as version ${String(number)} of the artifact “${before.title}” (${before.id}).`,
        );

        return { id: before.id, title: before.title, version: number, kind };
      }

      const title = body.title ?? body.name;

      const id = create(
        session.id,
        session.ownedBy,
        title,
        saved,
        `user:${caller.person.id}`,
        "published from a file",
      );

      const artifact = row(id);

      if (artifact !== undefined) {
        told(
          artifact,
          1,
          `${caller.person.name} published ${body.name} as the artifact “${title}” (${id}).`,
        );
      }

      return { id, title, version: 1, kind: kindOf(body.name) ?? "html" };
    },
  );

  routes.put(
    "artifacts/:id/pin",
    {
      auth: "person",
      body: Type.Object({ pinned: Type.Boolean() }),
      changes: ["artifacts"],
    },
    ({ caller, params, body }) => {
      const artifact = theirs(params.id, caller);

      if (body.pinned) {
        store.run(
          "insert or ignore into artifacts_pins (user_id, artifact_id, pinned_at) values (?, ?, ?)",
          caller.person.id,
          artifact.id,
          clock.now(),
        );
      } else {
        store.run(
          "delete from artifacts_pins where user_id = ? and artifact_id = ?",
          caller.person.id,
          artifact.id,
        );
      }

      return { pinned: body.pinned };
    },
  );

  routes.get(
    "activity",
    {
      auth: "person",
      query: Type.Object({
        view: Type.Optional(
          Type.Union([Type.Literal("mine"), Type.Literal("following")]),
        ),
      }),
    },
    async ({ caller, query }) =>
      activity.list(caller.person.id, query.view ?? "mine"),
  );

  routes.get(
    "waiting",
    {
      auth: "person",
      query: Type.Object({ session: Type.String({ minLength: 1 }) }),
    },
    ({ caller, query }) => {
      const session = sessions.get(query.session);

      // Only while a turn runs, which they follow.
      const reading =
        session?.archivedAt === null &&
        isBusy(session.status) &&
        sessions.sees(session.id, caller.person.id);

      return { threads: reading ? untold(query.session).length : 0 };
    },
  );

  routes.get("activity/unread", { auth: "person" }, ({ caller }) => ({
    unread: activity.unread(caller.person.id),
  }));

  routes.post(
    "activity/read",
    {
      auth: "person",
      body: Type.Object({
        ids: Type.Optional(
          Type.Array(Type.String({ minLength: 1 }), { maxItems: 200 }),
        ),
      }),
      changes: ["artifacts"],
    },
    ({ caller, body }) => {
      activity.read(caller.person.id, body.ids);

      return { read: true };
    },
  );

  routes.get("activity/settings", { auth: "person" }, ({ caller }) =>
    activity.settings(caller.person.id),
  );

  routes.put(
    "activity/settings",
    {
      auth: "person",
      body: Type.Object({
        topic: Type.Union(activityTopics.map((each) => Type.Literal(each))),
        on: Type.Boolean(),
      }),
      changes: ["artifacts"],
    },
    ({ caller, body }) => {
      activity.set(caller.person.id, body.topic, body.on);

      return activity.settings(caller.person.id);
    },
  );

  routes.get("pins", { auth: "person" }, ({ caller }) => ({
    artifacts: store
      .all<Row>(
        `select a.* from artifacts_artifacts a
           join artifacts_pins p on p.artifact_id = a.id
           where p.user_id = ? order by p.pinned_at`,
        caller.person.id,
      )
      .filter((each) => sees(each, caller.person.id))
      .map((each) => summary(each, caller.person.id)),
  }));

  const canvasProblems = async (
    id: string,
    number: number,
  ): Promise<Pick<Published, "problems" | "problemsIn">> => {
    const artifact = row(id);

    if (
      artifact === undefined ||
      !filesOf(id, number).some(({ path }) => path === "canvas.json")
    ) {
      return {};
    }

    const read = await canvasFor(artifact, versionOf(artifact, number));

    const problems = read.error === null ? read.canvas?.problems : [read.error];

    return problems === undefined || problems.length === 0
      ? {}
      : { problems, problemsIn: "canvas.json" };
  };

  routes.post(
    "session/artifacts",
    {
      auth: "session",
      body: Type.Object({
        name: Type.String({ minLength: 1, maxLength: 255 }),
        hash: Type.String({ pattern: blobHash.source }),
        // A folder's files, the entry, name, among them.
        files: uploadedFiles,
        title: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
        id: Type.Optional(Type.String({ minLength: 1 })),
        note: Type.Optional(Type.String({ maxLength: 200 })),
        base: Type.Optional(Type.Integer({ minimum: 1 })),
      }),
      changes: ["artifacts"],
    },
    async ({ caller, body }): Promise<Published> => {
      const saved = await publishable(body.name, body.hash, body.files);
      const author: Actor = `session:${caller.session.id}`;

      if (body.id !== undefined) {
        const artifact = row(body.id);

        if (artifact?.session_id !== caller.session.id) {
          throw new NotFound(
            `no artifact ${body.id} published from this Session`,
          );
        }

        const latest = versionOf(artifact);

        const newer = (): string =>
          `Version ${String(latest.number)} of “${artifact.title}” is newer than ${body.base === undefined ? "yours" : `version ${String(body.base)}`}: ${byOf(latest.author)} made it${latest.note === "" ? "" : ` (${latest.note})`}. Read it with read_artifact, merge your change into it, and publish again with base ${String(latest.number)}.`;

        // Without a base Pi may not know that a person edited it.
        if (body.base === undefined && latest.author.startsWith("user:")) {
          throw new HttpError(409, newer(), "stale");
        }

        onLatest(body.base, latest, newer);

        if (body.title !== undefined) {
          store.run(
            "update artifacts_artifacts set title = ? where id = ?",
            body.title,
            artifact.id,
          );
        }

        const number = addVersion(artifact.id, saved, author, body.note);

        return {
          id: artifact.id,
          title: body.title ?? artifact.title,
          version: number,
          kind: kindOf(body.name) ?? "html",
          ...(await canvasProblems(artifact.id, number)),
          ...(await systemProblems(artifact.id, number)),
        };
      }

      const title = body.title ?? body.name;

      const id = create(
        caller.session.id,
        caller.session.ownedBy,
        title,
        saved,
        author,
        body.note,
      );

      return {
        id,
        title,
        version: 1,
        kind: kindOf(body.name) ?? "html",
        ...(await canvasProblems(id, 1)),
        ...(await systemProblems(id, 1)),
      };
    },
  );

  routes.get(
    "session/artifacts",
    {
      auth: "session",
      query: Type.Object({ query: Type.String({ maxLength: 200 }) }),
    },
    ({ caller, query }) => {
      const words = query.query.toLowerCase().split(/\s+/).filter(Boolean);

      const matches = recent(null)
        .filter((each) => reaches(caller.session, each))
        .filter((each) =>
          words.every((word) => each.title.toLowerCase().includes(word)),
        )
        .map((each) => summary(each, null));

      return {
        artifacts: matches.slice(0, shownMatches),
        more: Math.max(0, matches.length - shownMatches),
      };
    },
  );

  routes.get(
    "session/artifacts/:id/comments",
    { auth: "session" },
    ({ caller, params }) => ({
      comments: comments(sessionArtifact(caller, params.id).id, null),
    }),
  );

  // Pi's own thread, on the latest version: on a passage of a Markdown
  // doc only when it's there, so it's pinned where Pi meant.
  routes.post(
    "session/artifacts/:id/comments",
    {
      auth: "session",
      body: Type.Object({
        text: Type.String({ minLength: 1, maxLength: 10_000 }),
        quote: Type.Optional(Type.String({ minLength: 1, maxLength: 2000 })),
        file: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
        kind: Type.Optional(
          Type.Union([
            Type.Literal("comment"),
            Type.Literal("question"),
            Type.Literal("suggestion"),
          ]),
        ),
      }),
      changes: ["artifacts"],
    },
    async ({ caller, params, body }) => {
      const artifact = sessionArtifact(caller, params.id);

      piWrites(caller, artifact);

      const latest = versionOf(artifact);

      if (
        body.quote !== undefined &&
        kindOf(latest.name) === "markdown" &&
        !new TextDecoder().decode(await content(latest)).includes(body.quote)
      ) {
        throw new BadRequest(
          `quote isn't in version ${String(latest.number)}: read it with read_artifact and quote it exactly.`,
        );
      }

      await onFile(
        artifact,
        latest,
        body.file,
        " board: name a board from read_artifact",
      );

      const id = Bun.randomUUIDv7();
      const author = caller.session.startedBy;

      store.run(
        "insert into artifacts_comments (id, artifact_id, version, author_user_id, by_pi, kind, quote, file, body, created_at) values (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)",
        id,
        artifact.id,
        latest.number,
        author,
        body.kind ?? "comment",
        body.quote ?? "",
        body.file ?? "",
        body.text,
        clock.now(),
      );

      if (author !== null) {
        const to = new Map<string, ActivityKind>();

        if (artifact.owner_user_id !== null) {
          to.set(artifact.owner_user_id, "comment");
        }

        for (const each of mentioned(body.text)) {
          to.set(each, "mention");
        }

        activity.tell(artifact.id, to, {
          comment: id,
          actor: author,
          byPi: true,
        });
      }

      return { id };
    },
  );

  // The threads people asked Pi in since it last read them, oldest first,
  // with their replies. Only the ones returned count as read, and Pi
  // isn't told of those once its turn ends.
  routes.post(
    "session/comments/sent",
    { auth: "session", changes: ["artifacts"] },
    ({ caller }) => {
      const waiting = store.all<CommentRow & { title: string }>(
        `select c.*, a.title from artifacts_comments c
           join artifacts_artifacts a on a.id = c.artifact_id
           where a.session_id = ? and c.parent_id is null and c.sent_to_pi = 1
             and c.resolved_at is null and c.read_at is null
           order by c.asked_at, c.id`,
        caller.session.id,
      );

      const shown = waiting.slice(0, shownThreads);
      const now = clock.now();

      store.transaction(() => {
        for (const each of shown) {
          store.run(
            "update artifacts_comments set read_at = ?, told_at = coalesce(told_at, ?) where id = ?",
            now,
            now,
            each.id,
          );
        }
      });

      const byArtifact = new Map(
        [...new Set(shown.map((each) => each.artifact_id))].map((id) => [
          id,
          comments(id, null),
        ]),
      );

      return {
        threads: shown.map((each) => ({
          artifact: each.artifact_id,
          title: each.title,
          comments: (byArtifact.get(each.artifact_id) ?? []).filter(
            (comment) => comment.id === each.id || comment.parent === each.id,
          ),
        })),
        more: waiting.length - shown.length,
      };
    },
  );

  // Pi moves and removes people's stickies in the artifact's own Session;
  // elsewhere it may only what whoever started the Session may.
  const piThread = (caller: SessionCaller, id: string): CommentRow => {
    const found = store.get<CommentRow>(
      "select * from artifacts_comments where id = ? and parent_id is null",
      id,
    );

    const artifact = found === undefined ? undefined : row(found.artifact_id);

    if (
      found === undefined ||
      artifact === undefined ||
      !reaches(caller.session, artifact)
    ) {
      throw new NotFound(`no comment thread ${id}`);
    }

    piWrites(caller, artifact);

    return found;
  };

  // Pi's word in a thread is via whoever sent it, or else whoever
  // started the Session.
  const via = (caller: SessionCaller, top: CommentRow): string | null =>
    top.sent_by_user_id ?? caller.session.startedBy;

  // Pi answers once per person's word, in a thread that's still open.
  const answerable = (caller: SessionCaller, id: string): CommentRow => {
    const top = piThread(caller, id);

    if (top.resolved_at !== null) {
      throw new HttpError(
        409,
        `Thread ${top.id} is resolved. A person reopens it to ask again.`,
        "resolved",
      );
    }

    const last = store.get<{ by_pi: number }>(
      "select by_pi from artifacts_comments where id = ? or parent_id = ? order by created_at desc, id desc limit 1",
      top.id,
      top.id,
    );

    if (last?.by_pi === 1) {
      throw new HttpError(
        409,
        `You already answered thread ${top.id} and no one has written since.`,
        "answered",
      );
    }

    return top;
  };

  const answer = (
    caller: SessionCaller,
    top: CommentRow,
    text: string,
    on?: number,
  ): string => {
    const id = Bun.randomUUIDv7();

    store.run(
      "insert into artifacts_comments (id, artifact_id, version, parent_id, author_user_id, by_pi, body, created_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      id,
      top.artifact_id,
      on ?? versions(top.artifact_id).at(-1)?.number ?? top.version,
      top.id,
      via(caller, top),
      text,
      clock.now(),
    );

    return id;
  };

  const toldOfAnswer = (
    caller: SessionCaller,
    top: CommentRow,
    id: string,
  ): void => {
    const actor = via(caller, top);

    if (actor !== null) {
      activity.tell(
        top.artifact_id,
        new Map(threadPeople(top.id).map((each) => [each, "reply"])),
        { comment: id, actor, byPi: true },
      );
    }
  };

  routes.post(
    "session/comments/:thread/reply",
    {
      auth: "session",
      body: Type.Object({
        text: Type.String({ minLength: 1, maxLength: 10_000 }),
      }),
      changes: ["artifacts"],
    },
    ({ caller, params, body }) => {
      const top = answerable(caller, params.thread);
      const id = answer(caller, top, body.text);

      toldOfAnswer(caller, top, id);

      return { id };
    },
  );

  // Only in Markdown, and only text that's in the latest version once,
  // so a person sees exactly what changes.
  routes.post(
    "session/comments/:thread/suggest",
    {
      auth: "session",
      body: Type.Object({
        find: Type.String({ minLength: 1, maxLength: 10_000 }),
        replace: Type.String({ maxLength: 10_000 }),
        text: Type.Optional(Type.String({ maxLength: 10_000 })),
      }),
      changes: ["artifacts"],
    },
    async ({ caller, params, body }) => {
      const top = answerable(caller, params.thread);
      const artifact = row(top.artifact_id);

      if (artifact === undefined) {
        throw new NotFound(`no comment thread ${top.id}`);
      }

      const latest = versionOf(artifact);

      if (kindOf(latest.name) !== "markdown") {
        throw new BadRequest(
          "Edits are suggested on Markdown artifacts only. Reply, or publish a new version.",
        );
      }

      const times = occurrences(
        new TextDecoder().decode(await content(latest)),
        body.find,
      );

      if (times !== 1) {
        throw new BadRequest(
          times === 0
            ? `find isn't in version ${String(latest.number)}: read it with read_artifact and quote it exactly.`
            : `find is in version ${String(latest.number)} ${String(times)} times: quote more of it, so it's there once.`,
        );
      }

      // Checked again, as a person may have written while Pi read.
      const still = answerable(caller, params.thread);

      const id = store.transaction(() => {
        const made = answer(caller, still, body.text ?? "", latest.number);

        store.run(
          "insert into artifacts_suggestions (comment_id, version, find, replace) values (?, ?, ?, ?)",
          made,
          latest.number,
          body.find,
          body.replace,
        );

        return made;
      });

      toldOfAnswer(caller, still, id);

      return { id };
    },
  );

  routes.post(
    "session/comments/:thread/resolve",
    { auth: "session", changes: ["artifacts"] },
    ({ caller, params }) => {
      const top = piThread(caller, params.thread);

      store.run(
        "update artifacts_comments set resolved_at = ?, resolved_by_pi = 1 where id = ? and resolved_at is null",
        clock.now(),
        top.id,
      );

      resolvedDecision(top, true);

      return { resolved: top.id };
    },
  );

  routes.get(
    "session/artifacts/:id/files",
    { auth: "session", query: version },
    async ({ caller, params, query }) => {
      const artifact = sessionArtifact(caller, params.id);
      const found = versionOf(artifact, query.v);
      const decision = (await docOf(artifact, null, found))?.decision;
      const asked = decisionThread(artifact);
      const files = filesOf(artifact.id, found.number);

      const used = await usedSystem(artifact, found, {
        session: caller.session,
        person: sessionPersonId(caller),
      });

      return {
        version: found.number,
        entry: found.name,
        files: files.map(({ path, size }) => ({ path, size })),
        ...(used !== undefined && { system: used }),
        ...(shownOf(artifact.id, found).type === "system" && {
          tokens:
            (await systemProblems(artifact.id, found.number)).problems ?? [],
        }),
        ...(files.some(({ path }) => path === "canvas.json") && {
          canvas: {
            ...(await canvasFor(artifact, found)),
            stickies: stickiesOf(artifact, null),
          },
        }),
        ...(decision !== undefined && {
          decision: {
            ...decision,
            orphaned: votesOf(artifact).flatMap(({ user_id, option }) =>
              option === null ||
              decision.options.some(({ key }) => key === option)
                ? []
                : [{ option, by: nameOf(user_id) }],
            ),
            decidedBy:
              asked?.resolved_at !== null ||
              artifact.session_id !== caller.session.id
                ? null
                : nameOf(asked.sent_by_user_id ?? asked.author_user_id),
            questions: comments(artifact.id, null).filter(
              (each) =>
                each.parent === null &&
                each.kind === "question" &&
                !each.resolved,
            ),
          },
        }),
      };
    },
  );

  // The version's entry, or the file of it at path.
  routes.get(
    "session/artifacts/:id/file",
    { auth: "session", query: versionFile },
    async ({ caller, params, query }) => {
      const artifact = sessionArtifact(caller, params.id);
      const found = versionOf(artifact, query.v);
      const file = fileOf(artifact.id, found, query.path);

      return new Response(
        await content({ number: found.number, hash: file.hash }),
        {
          headers: {
            "content-type": "application/octet-stream",
            "x-artifact-name": encodeURIComponent(file.path),
            "x-artifact-version": String(found.number),
          },
        },
      );
    },
  );
});
