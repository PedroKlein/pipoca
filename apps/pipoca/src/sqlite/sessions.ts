import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import type {
  Actor,
  Clock,
  ImageAttachment,
  SessionAccess,
  SessionStatus,
  StartAgent,
  ThinkingLevel,
  ToolResult,
  Workspace,
  WorkspaceRemoval,
} from "@pipoca/protocol";
import {
  defaultProfileId as sharedDefault,
  type ProfileFolders,
  type ProfileStore,
} from "@pipoca/profiles";
import type {
  OutboxStore,
  Queued,
  SessionStore,
  StoredSession,
  StoredVoice,
  Unsent,
} from "@pipoca/sessions";
import { transaction } from "./database";
import { iso, isoOrNull, ms, msOrNull, userOf } from "./rows";

interface SessionRow {
  id: string;
  environment_id: string;
  plugin: string | null;
  plugin_key: string | null;
  provider: string;
  runner: string | null;
  profile_id: string;
  workspace: string;
  model_provider: string | null;
  model_id: string | null;
  system_prompt: string | null;
  first_message: string | null;
  thinking: ThinkingLevel | null;
  title: string | null;
  status: SessionStatus;
  generation: number;
  created_at: number;
  last_used_at: number;
  interrupted_at: number | null;
  error: string | null;
  archived_at: number | null;
  workspace_removal: WorkspaceRemoval | null;
  workspace_kept_reason: string | null;
  started_by: string | null;
  acts_as_plugin: string | null;
  acts_as: string | null;
  agent: string | null;
  proposes: number;
}

interface VoiceRow {
  kind: StoredVoice["kind"];
  actor: Actor;
  text: string | null;
  quote_from: string | null;
  quote_text: string | null;
  plugin: string | null;
  notice: string | null;
  at: number;
}

export function sessionStore(
  db: DatabaseSync,
  clock: Clock,
  profiles: ProfileFolders | undefined,
): SessionStore {
  const toSession = (row: SessionRow): StoredSession => ({
    id: row.id,
    environmentId: row.environment_id,
    plugin:
      row.plugin === null || row.plugin_key === null
        ? null
        : { id: row.plugin, key: row.plugin_key },
    provider: row.provider,
    runner: row.runner,
    profileId: row.profile_id,
    workspace: JSON.parse(row.workspace) as Workspace,
    model:
      row.model_provider === null || row.model_id === null
        ? null
        : { provider: row.model_provider, id: row.model_id },
    systemPrompt: row.system_prompt,
    thinking: row.thinking,
    firstMessage: row.first_message,
    title: row.title,
    status:
      row.status === "stopped" && row.archived_at === null
        ? "sleeping"
        : row.status,
    generation: row.generation,
    createdAt: iso(row.created_at),
    lastUsedAt: iso(row.last_used_at),
    interruptedAt: isoOrNull(row.interrupted_at),
    error: row.error,
    archivedAt: isoOrNull(row.archived_at),
    workspaceRemoval: row.workspace_removal,
    workspaceKeptReason: row.workspace_kept_reason,
    startedBy: row.started_by,
    actsAs:
      row.acts_as_plugin === null || row.acts_as === null
        ? null
        : { plugin: row.acts_as_plugin, name: row.acts_as },
    agent: row.agent === null ? null : (JSON.parse(row.agent) as StartAgent),
    proposes: row.proposes === 1,
  });

  const sessionRows = (statement: StatementSync, ...params: SQLInputValue[]) =>
    (statement.all(...params) as unknown as SessionRow[]).map(toSession);

  const insertSession = db.prepare(
    "insert into sessions (id, environment_id, plugin, plugin_key, runner, profile_id, workspace, model_provider, model_id, system_prompt, first_message, thinking, title, status, generation, created_at, last_used_at, interrupted_at, error, archived_at, workspace_removal, workspace_kept_reason, started_by, acts_as_plugin, acts_as, agent, proposes) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );

  const updateSession = db.prepare(
    "update sessions set runner = ?, workspace = ?, status = ?, generation = ?, last_used_at = ?, interrupted_at = ?, error = ?, archived_at = ?, workspace_removal = ?, workspace_kept_reason = ? where id = ?",
  );

  const withProvider =
    "select sessions.*, environments.slug as provider from sessions join environments on environments.id = sessions.environment_id";

  const selectSession = db.prepare(`${withProvider} where sessions.id = ?`);

  // Null params match any row. A person's Sessions are those in their own
  // Environments that they or nobody started, and the team's are those in
  // its Environments (ADR 0064).
  const selectSessions = db.prepare(
    `${withProvider}
     where (?1 = 1 or sessions.archived_at is null)
       and (?2 is null or (sessions.plugin = ?2 and sessions.plugin_key = ?3))
       and (?4 is null
         or (?4 = 'team' and environments.owner_user_id is null)
         or (?4 = 'person'
           and environments.owner_user_id is not null
           and coalesce(sessions.started_by, environments.owner_user_id) = ?5))
     order by sessions.last_used_at desc, sessions.created_at desc`,
  );

  const selectVoices = db.prepare(
    "select kind, actor, text, quote_from, quote_text, plugin, notice, at from session_messages where session_id = ? order by seq",
  );

  const insertVoice = db.prepare(
    "insert into session_messages (session_id, seq, kind, actor, user_id, request_id, text, quote_from, quote_text, plugin, notice, at) values (?1, (select coalesce(max(seq), 0) + 1 from session_messages where session_id = ?1), ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) on conflict (session_id, request_id) do nothing",
  );

  const insertBinding = db.prepare(
    "insert into session_bindings (plugin, key, session_id, created_at) values (?, ?, ?, ?) on conflict (plugin, key) do update set session_id = excluded.session_id, created_at = excluded.created_at",
  );

  const selectBinding = db.prepare(
    "select session_id from session_bindings where plugin = ? and key = ?",
  );

  const selectAccess = db.prepare("select access from sessions where id = ?");

  const selectAccessPeople = db.prepare(
    "select user_id from session_access_people where session_id = ? order by rowid",
  );

  const updateAccess = db.prepare(
    "update sessions set access = ? where id = ?",
  );

  const deleteAccessPeople = db.prepare(
    "delete from session_access_people where session_id = ?",
  );

  const insertAccessPerson = db.prepare(
    "insert or ignore into session_access_people (session_id, user_id) values (?, ?)",
  );

  const selectByEnvironment = db.prepare(
    `${withProvider} where environments.slug = ? and status in (select value from json_each(?)) order by sessions.created_at`,
  );

  const selectByRunner = db.prepare(
    `${withProvider} where environments.slug = ? and runner = ? and status in (select value from json_each(?)) order by sessions.created_at`,
  );

  const selectPendingRemovals = db.prepare(
    `${withProvider} where environments.slug = ? and (runner = ? or runner is null) and status = ? and workspace_removal in (?, ?) order by sessions.created_at`,
  );

  const countTranscript = db.prepare(
    "select count(*) as n from transcript_lines where session_id = ?",
  );

  const insertTranscriptLine = db.prepare(
    "insert into transcript_lines (session_id, line, entry) values (?, ?, ?)",
  );

  const updateTitle = db.prepare("update sessions set title = ? where id = ?");

  const updateModel = db.prepare(
    "update sessions set model_provider = ?, model_id = ? where id = ?",
  );

  const selectDefault = db.prepare(
    "select default_profile_id from users where id = ?",
  );

  const selectDefaultEnvironment = db.prepare(
    "select default_environment_id from users where id = ?",
  );

  const selectTrust = db.prepare(
    "select trusted from repository_trust where owner_user_id is ? and repository = ?",
  );

  const deleteTrust = db.prepare(
    "delete from repository_trust where owner_user_id is ? and repository = ?",
  );

  const insertTrust = db.prepare(
    "insert into repository_trust (owner_user_id, repository, trusted, decided_at) values (?, ?, ?, ?)",
  );

  const selectTranscript = db.prepare(
    "select entry from transcript_lines where session_id = ? and line >= ? order by line",
  );

  return {
    insert: (s) => {
      insertSession.run(
        s.id,
        s.environmentId,
        s.plugin?.id ?? null,
        s.plugin?.key ?? null,
        s.runner,
        s.profileId,
        JSON.stringify(s.workspace),
        s.model?.provider ?? null,
        s.model?.id ?? null,
        s.systemPrompt,
        s.firstMessage,
        s.thinking,
        s.title,
        storedStatus(s.status),
        s.generation,
        ms(s.createdAt),
        ms(s.lastUsedAt),
        msOrNull(s.interruptedAt),
        s.error,
        msOrNull(s.archivedAt),
        s.workspaceRemoval,
        s.workspaceKeptReason,
        s.startedBy,
        s.actsAs?.plugin ?? null,
        s.actsAs?.name ?? null,
        s.agent === null ? null : JSON.stringify(s.agent),
        s.proposes ? 1 : 0,
      );
    },
    update: (s) => {
      updateSession.run(
        s.runner,
        JSON.stringify(s.workspace),
        storedStatus(s.status),
        s.generation,
        ms(s.lastUsedAt),
        msOrNull(s.interruptedAt),
        s.error,
        msOrNull(s.archivedAt),
        s.workspaceRemoval,
        s.workspaceKeptReason,
        s.id,
      );
    },
    get: (id) => {
      const row = selectSession.get(id) as SessionRow | undefined;

      return row && toSession(row);
    },
    list: ({ includeArchived, plugin: ownedBy, owner }) => {
      const person = owner === undefined ? null : "person";

      return sessionRows(
        selectSessions,
        includeArchived ? 1 : 0,
        ownedBy?.id ?? null,
        ownedBy?.key ?? null,
        owner === null ? "team" : person,
        owner ?? null,
      );
    },
    access: (id) => {
      const row = selectAccess.get(id) as
        { access: SessionAccess["kind"] } | undefined;

      if (row === undefined || row.access === "team") {
        return undefined;
      }

      return row.access === "view"
        ? { kind: "view" }
        : {
            kind: "named",
            people: (selectAccessPeople.all(id) as { user_id: string }[]).map(
              ({ user_id }) => user_id,
            ),
          };
    },
    setAccess: (id, access) => {
      transaction(db, () => {
        updateAccess.run(access.kind, id);
        deleteAccessPeople.run(id);

        if (access.kind === "named") {
          for (const person of access.people) {
            insertAccessPerson.run(id, person);
          }
        }
      });
    },
    voices: (id) =>
      (selectVoices.all(id) as unknown as VoiceRow[]).map((row) => ({
        kind: row.kind,
        actor: row.actor,
        at: iso(row.at),
        ...(row.text !== null && { text: row.text }),
        ...(row.quote_from !== null &&
          row.quote_text !== null && {
            quote: { from: row.quote_from, text: row.quote_text },
          }),
        ...(row.plugin !== null &&
          row.notice !== null && {
            notice: {
              plugin: row.plugin,
              ...(JSON.parse(row.notice) as {
                kind: string;
                data?: unknown;
                about?: string;
              }),
            },
          }),
      })),
    addVoice: (id, voice) =>
      insertVoice.run(
        id,
        voice.kind,
        voice.actor,
        voice.actor.startsWith("user:")
          ? voice.actor.slice("user:".length)
          : null,
        voice.requestId ?? null,
        voice.text ?? null,
        voice.quote?.from ?? null,
        voice.quote?.text ?? null,
        voice.notice?.plugin ?? null,
        voice.notice === undefined
          ? null
          : JSON.stringify({
              kind: voice.notice.kind,
              data: voice.notice.data,
              about: voice.notice.about,
            }),
        ms(voice.at),
      ).changes > 0,
    outbox: outboxStore(db),
    bindings: {
      bind: (plugin, key, sessionId, at) => {
        insertBinding.run(plugin, key, sessionId, at);
      },
      boundTo: (plugin, key) =>
        (selectBinding.get(plugin, key) as { session_id: string } | undefined)
          ?.session_id,
    },
    byEnvironment: (provider, statuses) =>
      sessionRows(selectByEnvironment, provider, JSON.stringify(statuses)),
    byRunner: (provider, runner, statuses) =>
      sessionRows(selectByRunner, provider, runner, JSON.stringify(statuses)),
    pendingRemovals: (provider, runner) =>
      sessionRows(
        selectPendingRemovals,
        provider,
        runner,
        "stopped" satisfies SessionStatus,
        "pending" satisfies WorkspaceRemoval,
        "forced" satisfies WorkspaceRemoval,
      ),
    transcriptLength: (id) => (countTranscript.get(id) as { n: number }).n,
    appendTranscript: (id, start, lines) => {
      transaction(db, () => {
        lines.forEach((entry, i) =>
          insertTranscriptLine.run(id, start + i, entry),
        );
      });
    },
    setModel: (id, model) => {
      updateModel.run(model.provider, model.id, id);
    },
    setTitle: (id, title) => {
      updateTitle.run(title, id);
    },
    transcript: (id, from) =>
      (selectTranscript.all(id, from) as { entry: string }[]).map(
        (r) => r.entry,
      ),
    profile: (id) => profiles?.read(id),
    profileFiles: (id, personId) => profiles?.files(id, personId ?? undefined),
    modelKeys: (id, personId) =>
      profiles?.modelKeys(id, personId ?? undefined) ?? {},
    baseProfileFiles: (personId) => profiles?.layers(personId ?? undefined),
    // Owners use the shared default Profile until they pick another
    // (ADR 0041).
    defaultProfileId: (ownerId) =>
      (
        selectDefault.get(ownerId) as
          { default_profile_id: string | null } | undefined
      )?.default_profile_id ?? sharedDefault,
    defaultEnvironmentId: (userId) =>
      (
        selectDefaultEnvironment.get(userId) as
          { default_environment_id: string | null } | undefined
      )?.default_environment_id ?? null,
    repositoryTrust: (ownerId, repository) => {
      const row = selectTrust.get(userOf(ownerId), repository) as
        { trusted: number } | undefined;

      return row === undefined ? null : row.trusted === 1;
    },
    setRepositoryTrust: (ownerId, repository, trusted) => {
      transaction(db, () => {
        deleteTrust.run(userOf(ownerId), repository);

        insertTrust.run(
          userOf(ownerId),
          repository,
          trusted ? 1 : 0,
          clock.now(),
        );
      });
    },
  };
}

export function profileStore(db: DatabaseSync, clock: Clock): ProfileStore {
  const selectBaseEditor = db.prepare(
    "select edited_by from base_profile_edits",
  );

  const upsertBaseEditor = db.prepare(
    "insert into base_profile_edits (id, edited_by, edited_at) values (1, ?, ?) on conflict (id) do update set edited_by = excluded.edited_by, edited_at = excluded.edited_at",
  );

  const selectDefault = db.prepare(
    "select default_profile_id from users where id = ?",
  );

  const updateDefault = db.prepare(
    "update users set default_profile_id = ? where id = ?",
  );

  const selectDefaultFor = db.prepare(
    "select id from users where default_profile_id = ?",
  );

  const selectProfileUse = db.prepare(
    "select 1 from sessions where profile_id = ? and archived_at is null limit 1",
  );

  return {
    // Owners use the shared default Profile until they pick another
    // (ADR 0041).
    defaultProfileId: (ownerId) =>
      (
        selectDefault.get(ownerId) as
          { default_profile_id: string | null } | undefined
      )?.default_profile_id ?? sharedDefault,
    setDefaultProfile: (ownerId, id) => {
      updateDefault.run(id, ownerId);
    },
    profileInUse: (id) => selectProfileUse.get(id) !== undefined,
    baseEdited: (userId) => {
      upsertBaseEditor.run(userId, clock.now());
    },
    baseEditor: () =>
      (selectBaseEditor.get() as { edited_by: string | null } | undefined)
        ?.edited_by ?? undefined,
    defaultFor: (id) =>
      (selectDefaultFor.all(id) as { id: string }[]).map((row) => row.id),
  };
}

interface OutboxRow {
  seq: number;
  session_id: string;
  plugin: string | null;
  actor: Actor;
  kind: Queued["kind"];
  text: string | null;
  notice: string | null;
  turn: number;
  generation: number | null;
  payload: string | null;
  dedupe: string | null;
  created_at: number;
  sent_at: number | null;
  acked_at: number | null;
}

function outboxStore(db: DatabaseSync): OutboxStore {
  const forget = db.prepare(
    "delete from session_outbox where session_id = ? and acked_at < ?",
  );

  const insert = db.prepare(
    "insert into session_outbox (session_id, plugin, actor, kind, text, notice, turn, generation, payload, dedupe, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (session_id, coalesce(plugin, ''), dedupe) where dedupe is not null do nothing",
  );

  const selectAfter = db.prepare(
    "select * from session_outbox where session_id = ? and seq > ? and acked_at is null order by seq limit 1",
  );

  const markSent = db.prepare(
    "update session_outbox set sent_at = ? where seq = ?",
  );

  const deleteOne = db.prepare("delete from session_outbox where seq = ?");

  const deleteKept = db.prepare(
    "delete from session_outbox where seq = ? and dedupe is null",
  );

  const markKept = db.prepare(
    "update session_outbox set sent_at = ?, acked_at = ? where seq = ?",
  );

  const deleteAcked = db.prepare(
    "delete from session_outbox where session_id = ? and seq <= ? and sent_at is not null and dedupe is null",
  );

  const keepKeys = db.prepare(
    "update session_outbox set acked_at = ? where session_id = ? and seq <= ? and sent_at is not null and acked_at is null",
  );

  const deleteAll = db.prepare(
    "delete from session_outbox where session_id = ? returning *",
  );

  const selectSessions = db.prepare(
    "select distinct session_id from session_outbox where acked_at is null",
  );

  const selectUnsent = db.prepare(
    "select * from session_outbox where session_id = ? and acked_at is null and sent_at is null order by seq",
  );

  const deleteUnsent = db.prepare(
    "delete from session_outbox where seq = (select seq from session_outbox where session_id = ? and acked_at is null and sent_at is null and kind = 'message' and actor like 'user:%' and text = ? order by seq limit 1) returning *",
  );

  return {
    add: (message, keysSince) => {
      forget.run(message.sessionId, keysSince);

      const { generation, payload } = payloadOf(message);

      return (
        insert.run(
          message.sessionId,
          message.plugin,
          message.actor,
          message.kind,
          message.kind === "tool_result" ? null : message.text,
          message.kind === "notice" ? JSON.stringify(message.notice) : null,
          message.kind === "message" ||
            (message.kind === "notice" && message.turn)
            ? 1
            : 0,
          generation,
          payload,
          message.dedupe,
          message.createdAt,
        ).changes > 0
      );
    },
    after: (sessionId, seq) => {
      const row = selectAfter.get(sessionId, seq) as OutboxRow | undefined;

      return row && queuedOf(row);
    },
    sent: (seq, at) => {
      markSent.run(at, seq);
    },
    remove: (seq) => {
      deleteOne.run(seq);
    },
    kept: (seq, at) => {
      deleteKept.run(seq);
      markKept.run(at, at, seq);
    },
    acked: (sessionId, seq, at) => {
      deleteAcked.run(sessionId, seq);
      keepKeys.run(at, sessionId, seq);
    },
    removeAll: (sessionId) =>
      (deleteAll.all(sessionId) as unknown as OutboxRow[])
        .filter(({ acked_at }) => acked_at === null)
        .map(queuedOf)
        .toSorted((a, b) => a.seq - b.seq),
    sessions: () =>
      (selectSessions.all() as { session_id: string }[]).map(
        ({ session_id }) => session_id,
      ),
    unsent: (sessionId) =>
      (selectUnsent.all(sessionId) as unknown as OutboxRow[]).map(queuedOf),
    takeBack: (sessionId, text) => {
      const row = deleteUnsent.get(sessionId, text) as OutboxRow | undefined;

      return row && queuedOf(row);
    },
  };
}

function payloadOf(message: Unsent): {
  generation: number | null;
  payload: string | null;
} {
  switch (message.kind) {
    case "tool_result":
      return {
        generation: message.generation,
        payload: JSON.stringify({ call: message.call, result: message.result }),
      };
    case "message":
      return {
        generation: null,
        payload:
          message.told === true
            ? JSON.stringify({
                told: true,
                images: message.images ?? [],
                delivery: message.delivery,
              })
            : null,
      };
    case "context":
      return {
        generation: null,
        payload:
          message.hidden === true ? JSON.stringify({ hidden: true }) : null,
      };
    case "notice":
      return { generation: null, payload: null };
  }
}

function queuedOf(row: OutboxRow): Queued {
  const base = {
    seq: row.seq,
    sessionId: row.session_id,
    plugin: row.plugin,
    actor: row.actor,
    dedupe: row.dedupe,
    createdAt: row.created_at,
    sent: row.sent_at !== null,
  };

  switch (row.kind) {
    case "message": {
      const told =
        row.payload === null
          ? undefined
          : (JSON.parse(row.payload) as {
              told: boolean;
              images: readonly ImageAttachment[];
              delivery?: "steer" | "followUp";
            });

      return {
        ...base,
        kind: row.kind,
        text: row.text ?? "",
        ...told,
      };
    }

    case "context":
      return {
        ...base,
        kind: row.kind,
        text: row.text ?? "",
        ...(row.payload !== null && { hidden: true }),
      };
    case "notice":
      return {
        ...base,
        kind: row.kind,
        text: row.text ?? "",
        notice: JSON.parse(row.notice ?? "{}") as {
          kind: string;
          data?: unknown;
        },
        turn: row.turn === 1,
      };
    case "tool_result": {
      const { call, result } = JSON.parse(row.payload ?? "{}") as {
        call: string;
        result: ToolResult;
      };

      return {
        ...base,
        kind: row.kind,
        generation: row.generation ?? 0,
        call,
        result,
      };
    }
  }
}

// SQLite can't widen the status check without rebuilding the sessions table,
// which every Session's rows hang off, so a sleeping Session is kept as a
// stopped one that isn't archived (ADR 0088).
function storedStatus(status: SessionStatus): SessionStatus {
  return status === "sleeping" ? "stopped" : status;
}
