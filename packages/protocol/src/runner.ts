import { Type } from "typebox";
import { postedEvent } from "./events";
import { reachedHost } from "./reach";
import {
  isolation,
  modelInfo,
  modelRef,
  startAgent,
  thinkingLevel,
  workspace,
} from "./session";
import type { Workspace } from "./session";
import { integer, nullable, strings, textMap, type Wire } from "./wire";

export const protocolVersion = 5;
export const versionHeader = "pipoca-protocol";
// Marks a Session part's request made by a tool call the person allowed.
export const askedHeader = "pipoca-asked";

// Runner and Environment names show in logs, container names and paths.
export const runnerName = Type.Refine(
  Type.String(),
  (name) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name),
  () =>
    "takes letters, digits, dots, dashes and underscores, no spaces, up to 64",
);

// A runner joins the pool of the Environment whose key it holds, under a name
// of its own, and gets a token for its other calls (ADR 0033).
export const joinRequest = Type.Object({ name: runnerName });

export type JoinRequest = Wire<typeof joinRequest>;

export const joined = Type.Object({
  token: Type.String(),
  // The provider name of the Environment it joined.
  environment: Type.String(),
});

export type Joined = Wire<typeof joined>;

// A runner's lease on its Sessions lasts this long after its last poll. Then
// a Session whose Workspace can be made again elsewhere moves to another
// runner, so a runner that can't poll stops those Sessions well before
// (ADR 0032).
export const leaseMs = 60_000;

// A Profile folder's or the docs folder's files by their path in it, base64
// encoded, and a hash of them all, which runners compare with their copy's
// (ADR 0041, ADR 0052).
export const profileFiles = Type.Object({
  hash: Type.String(),
  files: textMap,
  // The npm packages whose install scripts run (ADR 0091).
  allowedScripts: Type.Optional(strings),
});

export type ProfileFiles = Wire<typeof profileFiles>;

// A model provider that a Profile's packages and extensions register, and
// how it takes a login. The server lists its base Profile's with no logins,
// so its models are the ones the provider knows without one (ADR 0044).
const registeredProvider = Type.Object({
  id: Type.String({ minLength: 1 }),
  name: Type.String(),
  apiKey: Type.Boolean(),
  oauth: Type.Boolean(),
  models: strings,
});

export type RegisteredProvider = Wire<typeof registeredProvider>;

// What listing a Profile's providers found, and the packages it left out
// because they didn't install or load.
export const listedProviders = Type.Object({
  providers: Type.Array(registeredProvider),
  failed: Type.Array(
    Type.Object({ source: Type.String(), error: Type.String() }),
  ),
});

export type ListedProviders = Wire<typeof listedProviders>;

export const gitLogin = Type.Object({
  host: Type.String(),
  token: Type.String(),
  // Only for making the workspace: the Session's own git and gh never get
  // it, such as a token that could push for a Session that proposes.
  cloneOnly: Type.Optional(Type.Boolean()),
});

export type GitLogin = Wire<typeof gitLogin>;

// What a Session's Environment sets up on its machine (ADR 0032). The
// variables hold the Environment's secrets too.
const sessionEnvironment = Type.Object({
  isolation,
  image: nullable(Type.String()),
  setupScript: Type.String(),
  variables: textMap,
});

export type SessionEnvironment = Wire<typeof sessionEnvironment>;

const assignment = Type.Object({
  sessionId: Type.String(),
  generation: integer,
  profile: Type.Object({ id: Type.String(), hash: Type.String() }),
  // The hash of the docs every Session gets as files (ADR 0052). Older
  // servers leave it out.
  docs: Type.Optional(Type.String()),
  workspace,
  // Whether the user trusts the repository's own Pi configuration in .pi, or
  // null when nobody was asked yet (ADR 0031).
  trusted: nullable(Type.Boolean()),
  model: nullable(modelRef),
  thinking: nullable(thinkingLevel),
  systemPrompt: nullable(Type.String()),
  firstMessage: nullable(Type.String()),
  // Older servers leave it out.
  agent: Type.Optional(nullable(startAgent)),
  plugins: strings,
  // Each defined plugin's config when the Session started, without its
  // secrets.
  pluginConfig: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  // Session parts the Session must not run without, such as the meta
  // plugin's confirm. A runner that lacks one doesn't start it.
  requiredPlugins: Type.Optional(strings),
  // The installed plugins' Session parts, by name, with the SHA-256 of each
  // bundle. The runner fetches one it hasn't got (ADR 0022). They are
  // required too, so a runner from before them doesn't start the Session.
  installedParts: Type.Optional(textMap),
  environment: sessionEnvironment,
  // The keys sealed out of its Profile's models.json, by variable (ADR 0090),
  // apart from the Environment's, which its setup script gets. Older servers
  // leave it out.
  modelKeys: Type.Optional(textMap),
  // The git hosts the Session's owner connected (ADR 0043). Older servers
  // leave it out.
  gitLogins: Type.Optional(Type.Array(gitLogin)),
  // The Session proposes what it writes outside (ADR 0076), so its git and
  // gh get no token that could push, not even the Environment's own.
  proposes: Type.Optional(Type.Boolean()),
  // The Session last ran on another runner, so this one drops what it kept
  // of it and starts as a runner that never ran it (ADR 0032). Older servers
  // leave it out.
  fresh: Type.Optional(Type.Boolean()),
});

export type Assignment = Wire<typeof assignment>;

// A Session's own calls use its token, which reaches only that Session.
const sessionStart = Type.Object({
  ...assignment.properties,
  token: Type.String(),
});

export type SessionStart = Wire<typeof sessionStart>;

export const toolCall = Type.Object({
  generation: integer,
  id: Type.String(),
  name: Type.String(),
  input: Type.Unknown(),
});

export type ToolCall = Wire<typeof toolCall>;

const attempt = Type.Object({ sessionId: Type.String(), generation: integer });

export type Attempt = Wire<typeof attempt>;

export const workPoll = Type.Object({
  running: Type.Array(attempt),
  folders: strings,
  // The models logged in on the runner, and every model its providers
  // register, logged in or not (ADR 0044).
  models: Type.Array(modelInfo),
  registeredModels: Type.Optional(Type.Array(modelInfo)),
  // How many Sessions the runner takes at once. Absent means no limit.
  capacity: Type.Optional(Type.Integer({ minimum: 1 })),
  // A runner started for one Session, such as a pod on that Session's own
  // volume, takes only that Session, and that Session goes only to it.
  session: Type.Optional(Type.String()),
  // The private hosts its owner named with --reach, and whether each
  // answered (ADR 0080). Older runners leave it out.
  reach: Type.Optional(Type.Array(reachedHost)),
});

export type WorkPoll = Wire<typeof workPoll>;

const removal = Type.Object({
  sessionId: Type.String(),
  generation: integer,
  workspace,
  force: Type.Boolean(),
});

export type Removal = Wire<typeof removal>;

// A Session's start for logs. Only fields that hold no secrets or user text,
// so not its token, environment, git logins, prompts or plugin settings.
export function loggedStart({
  sessionId,
  generation,
  profile,
  model,
  thinking,
  plugins,
  workspace: started,
}: Assignment): Readonly<Record<string, unknown>> {
  return {
    sessionId,
    generation,
    profile,
    model,
    thinking,
    plugins,
    workspace: loggedWorkspace(started),
  };
}

function loggedWorkspace(logged: Workspace): Record<string, unknown> {
  switch (logged.kind) {
    case "folder":
      return { kind: logged.kind, path: logged.path };
    case "worktree":
      return { kind: logged.kind, path: logged.path, branch: logged.branch };
    case "clone":
      return {
        kind: logged.kind,
        repository: withoutUserinfo(logged.repository),
        branch: logged.branch,
      };
    case "repositories":
      return {
        kind: logged.kind,
        branch: logged.branch,
        repositories: logged.repositories.map(({ repository }) =>
          withoutUserinfo(repository),
        ),
      };
  }
}

// An scp-style git@host:path, which URL can't parse, has no password.
function withoutUserinfo(repository: string): string {
  const url = URL.parse(repository);
  if (url === null || (url.username === "" && url.password === "")) {
    return repository;
  }

  url.username = "";
  url.password = "";

  return url.href;
}

export const work = Type.Object({
  start: Type.Array(sessionStart),
  unload: Type.Array(attempt),
  remove: Type.Array(removal),
  // Every Profile's id, so runners can delete the folders of the others.
  profiles: strings,
  // True while no other runner could take the runner's Sessions, so it keeps
  // them running when it loses contact (ADR 0032). Older servers leave it out.
  alone: Type.Optional(Type.Boolean()),
});

export type Work = Wire<typeof work>;

// The server reads only that restore is a workspace with a kind; the runner
// that made it knows the rest.
const restore = Type.Unsafe<Workspace>(
  Type.Object({ kind: Type.String() }, { additionalProperties: true }),
);

const removalReport = Type.Union([
  // restore is the Workspace to prepare when the Session comes back, starting
  // from what the remotes still hold of its branch.
  Type.Object({ outcome: Type.Literal("removed"), restore }),
  // A kept workspace has restore when some of it was removed before the rest
  // failed, so what was removed can come back.
  Type.Object({
    outcome: Type.Literal("kept"),
    reason: Type.String(),
    restore: Type.Optional(restore),
  }),
]);

export type RemovalReport = Wire<typeof removalReport>;

// A report as the runner posts it, with the generation of the Removal it
// answers.
export const removalPost = Type.Intersect([
  removalReport,
  Type.Object({ generation: integer }),
]);

export type RemovalPost = Wire<typeof removalPost>;

export const trustAnswer = Type.Object({
  generation: integer,
  trusted: Type.Boolean(),
});

export type TrustAnswer = Wire<typeof trustAnswer>;

export const startFailure = Type.Object({
  generation: integer,
  error: Type.String(),
});

export type StartFailure = Wire<typeof startFailure>;

export const transcriptBatch = Type.Object({
  generation: integer,
  start: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  lines: strings,
});

export type TranscriptBatch = Wire<typeof transcriptBatch>;

export const transcriptAck = Type.Object({ acked: Type.Integer() });

export type TranscriptAck = Wire<typeof transcriptAck>;

export const livePost = Type.Object({
  generation: integer,
  events: Type.Array(postedEvent),
});

export type LivePost = Wire<typeof livePost>;
