import { type TRecord, type TRefine, type TSchema, Type } from "typebox";
import { quote } from "./events";
import { reachedHost } from "./reach";
import { runnerName } from "./runner";
import {
  isolation,
  modelInfo,
  modelRef,
  sessionAccess,
  thinkingLevel,
  workspaceRequest,
} from "./session";
import {
  anyMap,
  nonEmpty,
  nullable,
  strings,
  textMap,
  type Wire,
} from "./wire";

export const createSession = Type.Object({
  // Team work, which runs in a team Environment on a team Profile and
  // belongs to the team (ADR 0064).
  team: Type.Optional(Type.Boolean()),
  environment: Type.Optional(
    Type.String({ minLength: 1, description: "Environment id" }),
  ),
  profile: Type.Optional(
    Type.String({
      minLength: 1,
      description:
        "Profile id. Leave it out for the default, unless the user named one or a Profile's description fits the work better",
    }),
  ),
  workspace: workspaceRequest,
  model: Type.Optional(modelRef),
  thinking: Type.Optional(thinkingLevel),
  systemPrompt: Type.Optional(Type.String()),
  firstMessage: Type.Optional(Type.String()),
});

export type CreateSession = Wire<typeof createSession>;

// A fork of a Session, or of it up to one of its messages.
export const forkSession = Type.Object({
  from: Type.Object({
    session: Type.String({ minLength: 1, description: "Session id" }),
    entry: Type.Optional(nonEmpty),
  }),
  environment: Type.Optional(nonEmpty),
  personal: Type.Optional(Type.Boolean()),
});

export type ForkSession = Wire<typeof forkSession>;

const said = Type.Refine(
  Type.String(),
  (value) => value.trim() !== "",
  () => "must not be empty",
);

// What moving personal work to the team takes: the handoff summary the team
// Session starts from, and optionally where it runs.
export const moveToTeam = Type.Object({
  from: Type.Object({
    session: Type.String({ minLength: 1, description: "Session id" }),
  }),
  owner: Type.Literal("team"),
  summary: said,
  environment: Type.Optional(nonEmpty),
  profile: Type.Optional(nonEmpty),
});

export type MoveToTeam = Wire<typeof moveToTeam>;

// A new Session, a fork of one, or personal work moved to the team: each
// makes a new Session. Each shape takes only its own fields, so a body fits
// the one it means.
export const newSession = Type.Union(
  [createSession, forkSession, moveToTeam].map((shape) =>
    Type.Object(shape.properties, { additionalProperties: false }),
  ) as [typeof createSession, typeof forkSession, typeof moveToTeam],
);

// What a person changes on a Session.
export const sessionChange = Type.Object({
  archived: Type.Optional(Type.Boolean()),
  access: Type.Optional(sessionAccess),
});

// A team Session message for people, not Pi (ADR 0065).
// A retried POST with the same requestId is kept once.
export const teamMessage = Type.Object({
  text: said,
  to: Type.Enum(["team", "aside"]),
  quote: Type.Optional(quote),
  requestId: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
});

export type TeamMessage = Wire<typeof teamMessage>;

const variableName = /^[A-Za-z_][A-Za-z0-9_]*$/;

// Well under Linux's limit on one environment string, so spawns don't fail.
const maxVariableBytes = 32 * 1024;

const variableValue = Type.Refine(
  Type.String(),
  (value) =>
    !value.includes("\0") && Buffer.byteLength(value) <= maxVariableBytes,
  () =>
    `must be a string of at most ${String(maxVariableBytes)} bytes without NUL`,
);

// Variables by name, such as API_URL.
function variables<Value extends TSchema>(
  value: Value,
): TRefine<TRecord<"^.*$", Value>> {
  return Type.Refine(
    Type.Record(Type.String(), value, { maxProperties: 200 }),
    (named) => Object.keys(named).every((name) => variableName.test(name)),
    (named) =>
      `has an invalid name: ${Object.keys(named).find((name) => !variableName.test(name)) ?? ""}`,
  );
}

export const createEnvironment = Type.Object({
  name: runnerName,
  template: Type.Optional(Type.String()),
  // The team's own, whose runners host only team work (ADR 0064). Only
  // admins make one.
  team: Type.Optional(Type.Boolean()),
});

// A null secret removes it.
// How long a Session stays idle before it sleeps and frees its runner, and
// 0 for never (ADR 0088). A week at most.
const sleepMinutes = Type.Integer({ minimum: 0, maximum: 10_080 });

export const environmentUpdate = Type.Object({
  name: Type.Optional(said),
  isolation: Type.Optional(isolation),
  // A docker reference: no leading dash, so docker never reads it as a flag.
  image: Type.Optional(
    nullable(
      Type.String({
        pattern: "^[A-Za-z0-9][A-Za-z0-9._/:@-]*$",
        description: "Container image, or null for the default one",
      }),
    ),
  ),
  setupScript: Type.Optional(Type.String()),
  variables: Type.Optional(variables(variableValue)),
  secrets: Type.Optional(variables(nullable(variableValue))),
  sleepMinutes: Type.Optional(sleepMinutes),
});

export type EnvironmentUpdate = Wire<typeof environmentUpdate>;

// The key is shown once. Runners that joined with an Environment's earlier
// key are let go. A join key makes an Environment for the runner that joins
// with it.
export const environmentKey = Type.Object({ key: Type.String() });

export type EnvironmentKey = Wire<typeof environmentKey>;

const runner = Type.Object({
  name: Type.String(),
  online: Type.Boolean(),
  capacity: nullable(Type.Integer()),
  running: Type.Integer(),
});

export type Runner = Wire<typeof runner>;

// The plugin that starts an Environment's runners on demand, what the
// Environments page calls them, and how server setup offers its template.
const runnersFrom = Type.Object({
  plugin: Type.String(),
  label: Type.String(),
  icon: Type.String(),
  choice: Type.Optional(Type.String()),
  // False when its runners share no folders, so Sessions there work only in
  // repositories.
  sharesFolders: Type.Optional(Type.Boolean()),
  // True when it starts no second runner once the first is full.
  oneRunner: Type.Optional(Type.Boolean()),
  // True when its runners stop with the server.
  stopsWithServer: Type.Optional(Type.Boolean()),
});

export type RunnersFrom = Wire<typeof runnersFrom>;

// Runners join an Environment's pool by its provider name (ADR 0032).
export const environment = Type.Object({
  id: Type.String(),
  name: Type.String(),
  provider: Type.String(),
  ownerId: Type.String(),
  createdAt: Type.String(),
  online: Type.Boolean(),
  // A plugin starts runners for it when a Session needs one, such as
  // Kubernetes pods, so it takes Sessions with no runner online (ADR 0040).
  onDemand: Type.Boolean(),
  runnersFrom: nullable(runnersFrom),
  runners: Type.Array(runner),
  folders: strings,
  // The private hosts its runners reach, from their last reports (ADR 0080).
  reaches: Type.Array(reachedHost),
  // The models logged in on its online runners, and every model any of its
  // runners reported, kept after they go (ADR 0044).
  models: Type.Array(modelInfo),
  // `provider/id` of models an admin keeps out of the model pickers.
  hiddenModels: strings,
  // Models, by `provider/id`, or whole providers that failed recently, and
  // why.
  unavailableModels: Type.Array(
    Type.Object({ target: Type.String(), reason: Type.String() }),
  ),
  isolation,
  // Null runs containers from the default image.
  image: nullable(Type.String()),
  // Runs once on each machine, or in each image, before its first Session
  // (ADR 0032).
  setupScript: Type.String(),
  sleepMinutes,
  variables: textMap,
  // Secret values never leave the server except in a Session's assignment.
  secrets: strings,
  // Whether runners can join, which takes the Environment's key.
  hasKey: Type.Boolean(),
  // The admin's template it was made from, which sets its isolation, image
  // and setup script and the variables under its own (ADR 0049).
  templateId: nullable(Type.String()),
});

export type Environment = Wire<typeof environment>;

// A new Environment, with the key its runners join with, shown once.
export const createdEnvironment = Type.Object({
  ...environment.properties,
  key: Type.String(),
});

// What the UI says about an Environment: a runner is online, a plugin starts
// one when a Session needs it, or none can take a Session now (ADR 0040).
export function availability(
  of: Pick<Environment, "online" | "onDemand">,
): "Online" | "On demand" | "Offline" {
  if (of.online) {
    return "Online";
  }

  return of.onDemand ? "On demand" : "Offline";
}

// Where something imported came from: a folder or file a repository's
// pipoca.json lists, at a commit (ADR 0091).
const repositorySource = Type.Object({
  url: Type.String(),
  path: Type.String(),
  commit: Type.String(),
  takenAt: Type.Optional(Type.String()),
  // Of what came, to tell whether it was edited since.
  hash: Type.Optional(Type.String()),
});

export type RepositorySource = Wire<typeof repositorySource>;

export const fileChange = Type.Object({
  path: Type.String(),
  before: nullable(Type.String()),
  after: nullable(Type.String()),
});

export type FileChange = Wire<typeof fileChange>;

// What the repository holds now of something that came from it, next to what
// is here. No files when nothing changed.
export const newerVersion = Type.Object({
  commit: Type.String(),
  edited: Type.Boolean(),
  // A change can run code that didn't run before.
  runsCode: Type.Boolean(),
  files: Type.Array(fileChange),
});

export type NewerVersion = Wire<typeof newerVersion>;

// Takes the version the person looked at, in place of theirs or as a second
// one next to it.
export const takeNewer = Type.Object({
  commit: Type.String(),
  second: Type.Optional(Type.Boolean()),
});

// What a repository's pipoca.json lists that can be imported (ADR 0063).
const manifestEntry = Type.Object({
  name: Type.String(),
  path: Type.String(),
});

export type ManifestEntry = Wire<typeof manifestEntry>;

// The Environment templates a repository's pipoca.json lists.
export const repositoryManifest = Type.Object({
  templates: Type.Array(manifestEntry),
});

// Where a template comes from: a file a repository's pipoca.json lists.
export const repositoryImport = Type.Object({
  source: Type.Object({
    url: Type.String(),
    path: Type.Optional(Type.String()),
  }),
});

// What admins share for people's Environments: settings, never secrets or
// runners (ADR 0049).
const environmentTemplate = Type.Object({
  id: Type.String(),
  name: Type.String(),
  isolation,
  image: nullable(Type.String()),
  setupScript: Type.String(),
  variables: textMap,
  // The repository file a synced template follows (ADR 0063).
  source: nullable(repositorySource),
});

export type EnvironmentTemplate = Wire<typeof environmentTemplate>;

const {
  secrets: _,
  sleepMinutes: __,
  ...templateSettings
} = environmentUpdate.properties;

// A template as admins write it into pipoca.json. A template holds no
// secrets: they belong to each person's Environment.
export const templateEntry = Type.Object({
  ...templateSettings,
  id: Type.String(),
  source: Type.Optional(environmentTemplate.properties.source),
});

// A template as the server lists it, with the plugin that starts runners for
// Environments made from it, if any.
export const listedTemplate = Type.Object({
  ...environmentTemplate.properties,
  runnersFrom: nullable(runnersFrom),
});

export type ListedTemplate = Wire<typeof listedTemplate>;

// A Pi package source as Pi's settings take it, with Pi's optional filters
// for which of its resources load.
const piPackage = Type.Union([
  Type.String(),
  Type.Object({
    source: Type.String(),
    autoload: Type.Optional(Type.Boolean()),
    extensions: Type.Optional(strings),
    skills: Type.Optional(strings),
    prompts: Type.Optional(strings),
    themes: Type.Optional(strings),
  }),
]);

export type PiPackage = Wire<typeof piPackage>;

// What a Profile holds: a Pi agent directory without credentials (ADR 0031).
// An empty text leaves its file out.
export const profileContent = Type.Object({
  packages: Type.Array(piPackage, {
    description: "Pi packages, such as npm:pi-subagents",
  }),
  agentsMd: Type.String({ description: "AGENTS.md" }),
  systemMd: Type.String({ description: "SYSTEM.md, replacing Pi's" }),
  appendSystemMd: Type.String({ description: "APPEND_SYSTEM.md" }),
  mcpServers: anyMap,
  // Pi settings, such as defaultModel, other than packages.
  settings: Type.Record(Type.String(), Type.Unknown(), {
    description: "Pi settings",
  }),
  // What the layer leaves out of the layers below it (ADR 0074): a path
  // such as skills/review, package:<source>, mcp:<name>, or AGENTS.md:<layer>
  // and APPEND_SYSTEM.md:<layer> for one layer's text, the layer being
  // :base, :defaults or a Profile id.
  off: Type.Array(Type.String(), {
    description: "Inherited items turned off",
  }),
  // Install scripts of npm packages don't run, except those of the ones
  // named here (ADR 0091).
  allowedScripts: Type.Array(Type.String(), {
    description: "npm packages whose install scripts run",
  }),
});

export type ProfileContent = Wire<typeof profileContent>;

export const emptyProfile: ProfileContent = {
  packages: [],
  agentsMd: "",
  systemMd: "",
  appendSystemMd: "",
  mcpServers: {},
  settings: {},
  off: [],
  allowedScripts: [],
};

// A Pi agent folder in the server's config folder, named by its id
// (ADR 0041).
export const profile = Type.Object({
  ...profileContent.properties,
  id: Type.String(),
  name: Type.String(),
  // What the Profile is for, which assistants read to pick one for new work.
  description: Type.String(),
  // Null for a Profile shared with every user, which only admins change.
  ownerId: nullable(Type.String()),
  // The Profile this one builds on, which it gets everything from (ADR 0063).
  buildsOn: nullable(Type.String()),
  // The repository folder a synced Profile follows. Null for one people edit.
  source: nullable(repositorySource),
  createdAt: Type.String(),
  // New Sessions use the default Profile when nothing else names one.
  isDefault: Type.Boolean(),
});

export type Profile = Wire<typeof profile>;

// The listed Profiles this one builds on, nearest first.
export function buildsOnChain(
  start: Profile,
  profiles: readonly Profile[],
): readonly Profile[] {
  const found: Profile[] = [];

  for (
    let next = profiles.find(({ id }) => id === start.buildsOn);
    next !== undefined && next.id !== start.id && !found.includes(next);
    next = profiles.find(({ id }) => id === next.buildsOn)
  ) {
    found.push(next);
  }

  return found;
}

// The provider/id new Sessions on the Profile start with when they pick no
// model: each setting from the nearest of the Profile, the ones it builds
// on, then the layers under every Profile, nearest first (ADR 0074).
export function profileModel(
  picked: Profile | undefined,
  profiles: readonly Profile[],
  under: readonly ProfileContent[],
): string | undefined {
  const layers: readonly ProfileContent[] =
    picked === undefined ? [] : [picked, ...buildsOnChain(picked, profiles)];

  const nearest = (key: string): string | undefined =>
    [...layers, ...under]
      .flatMap(({ settings }) => {
        const value = settings[key];

        return typeof value === "string" ? [value] : [];
      })
      .at(0);

  const provider = nearest("defaultProvider");
  const model = nearest("defaultModel");

  return provider === undefined || model === undefined
    ? undefined
    : `${provider}/${model}`;
}

export const uploadedFiles = Type.Object({ files: textMap });

// Pipoca's own files, and what each machine keeps for itself: logins,
// Session history and installed packages (ADR 0041).
const machineOwned = new Set([
  "profile.json",
  "auth.json",
  "model-keys.json",
  "models-store.json",
  "sessions",
  "git",
  "npm",
  "tmp",
]);

// Whether a path, with / between its parts, is one a Profile folder holds.
export function profilePath(path: string): boolean {
  const parts = path.split("/");

  return (
    parts.every(
      (part) =>
        part !== "" &&
        part !== "." &&
        part !== ".." &&
        part !== "node_modules" &&
        part !== ".git" &&
        !part.endsWith(".tmp"),
    ) && !machineOwned.has(parts[0] ?? "")
  );
}

// A repository New Session offers (ADR 0043).
export const repositoryChoice = Type.Object({
  // What git clones.
  url: Type.String(),
  name: Type.String(),
  // The heading it is listed under, such as its host.
  group: Type.String(),
  // Its host, such as github.com, to filter by.
  host: Type.Optional(Type.String()),
  pushedAt: Type.Optional(Type.String()),
  language: Type.Optional(Type.String()),
  // On a host only some Environments reach (ADR 0080).
  private: Type.Optional(Type.Boolean()),
});

export type RepositoryChoice = Wire<typeof repositoryChoice>;

// Someone who can use the server, as admins list them on People.
// lastActive is when they last used the web app, to the minute.
export const person = Type.Object({
  id: Type.String(),
  name: Type.String(),
  admin: Type.Boolean(),
  settingUp: Type.Boolean(),
  lastActive: nullable(Type.String()),
  // An admin turned their access off.
  accessOff: Type.Optional(Type.Literal(true)),
});

export type Person = Wire<typeof person>;

export const personUpdate = Type.Object({
  admin: Type.Optional(Type.Boolean()),
  // Whether they can sign in and their own work runs.
  access: Type.Optional(Type.Boolean()),
});

// Who a user may name in team work, such as the people it is limited to.
const teammate = Type.Object({
  id: Type.String(),
  name: Type.String(),
  // What they're @-mentioned by in place of their name, if they chose it.
  username: Type.Optional(Type.String()),
  // The name they chose to be shown by, if it isn't their sign-in name.
  displayName: Type.Optional(Type.String()),
  // Used the web app in the last few minutes.
  here: Type.Optional(Type.Boolean()),
  // They can't use the server any more, so nothing new names them.
  accessOff: Type.Optional(Type.Literal(true)),
});

export type Teammate = Wire<typeof teammate>;

// Everyone sees people's names; admins also see the rest.
export const personView = Type.Object({
  ...teammate.properties,
  ...Type.Partial(Type.Omit(person, ["id", "name"])).properties,
});

// An admin's invite to the server (ADR 0063). One with an email lets that
// one person in once; one without is a link anyone may join with until it
// expires. An invited person gets in even where sign-in rules would refuse
// them, with the role the invite names.
export const invite = Type.Object({
  id: Type.String(),
  email: nullable(Type.String()),
  admin: Type.Boolean(),
  // The admin who made it.
  createdBy: Type.String(),
  createdAt: Type.String(),
  expiresAt: Type.String(),
  uses: Type.Integer(),
});

export type Invite = Wire<typeof invite>;

// A new invite with the token its link carries, shown once.
export const madeInvite = Type.Object({
  ...invite.properties,
  token: Type.String(),
});

export const inviteRequest = Type.Object({
  emails: Type.Optional(
    Type.Array(Type.String({ pattern: "^\\s*[^\\s@]+@[^\\s@]+\\s*$" }), {
      maxItems: 100,
    }),
  ),
  admin: Type.Optional(Type.Boolean()),
  days: Type.Optional(Type.Integer({ minimum: 1, maximum: 30 })),
});

// What the join page shows to someone who opened an invite's link.
// A line of what joining brings: something the team set up, or a step that
// is the newcomer's own.
const joinItem = Type.Object({
  title: Type.String(),
  summary: Type.String(),
  optional: Type.Boolean(),
});

export type JoinItem = Wire<typeof joinItem>;

export const joinInfo = Type.Object({
  email: nullable(Type.String()),
  admin: Type.Boolean(),
  // The name of the admin who invited them.
  invitedBy: Type.String(),
  team: nullable(Type.String()),
  // Derived from what admins chose for new people (ADR 0063).
  setUp: Type.Array(joinItem),
  yours: Type.Array(joinItem),
  expiresAt: Type.String(),
  passwordLogin: Type.Boolean(),
  // Sign-in links that carry the invite along.
  logins: Type.Array(
    Type.Object({ label: Type.String(), path: Type.String() }),
  ),
});

export type JoinInfo = Wire<typeof joinInfo>;

export const credentials = Type.Object({
  name: Type.String(),
  password: Type.String(),
});

// The person signed in, as sign-in answers.
export const user = Type.Object({
  id: Type.String(),
  name: Type.String(),
  admin: Type.Boolean(),
});

export type User = Wire<typeof user>;

export const signInStatus = Type.Object({
  user: nullable(user),
  // No one has an account yet, so the setup link makes the first.
  setup: Type.Boolean(),
  passwordLogin: Type.Boolean(),
  solo: Type.Boolean(),
  // Plugins' sign-in buttons, such as OIDC's.
  logins: Type.Array(
    Type.Object({ label: Type.String(), path: Type.String() }),
  ),
});

export type SignInStatus = Wire<typeof signInStatus>;

export const appLink = Type.Object({ link: Type.String() });

export const firstUser = Type.Object({
  ...credentials.properties,
  token: Type.String(),
  displayName: Type.Optional(Type.String()),
});

export const appSignIn = Type.Object({
  challenge: Type.String(),
});

// Where a person is in the first-run setup (ADR 0063). Steps they dismissed
// stop showing as reminders on home.
export const setupState = Type.Object({
  finished: Type.Boolean(),
  dismissed: strings,
  // An admin goes through the server's setup first, until an admin
  // finishes it (ADR 0072).
  serverPending: Type.Boolean(),
});

export type SetupState = Wire<typeof setupState>;

// Who a server is for: just the person who runs it, or a team (ADR 0072).
const serverUse = Type.Enum(["me", "team"]);

export type ServerUse = Wire<typeof serverUse>;

// The server's setup, which an admin does once. Who it is for lives in
// pipoca.json, and a solo install is always just for its person.
export const serverSetup = Type.Object({
  usedBy: nullable(serverUse),
  solo: Type.Boolean(),
  finished: Type.Boolean(),
});

export type ServerSetup = Wire<typeof serverSetup>;

export const serverSetupChange = Type.Object({
  usedBy: Type.Optional(serverUse),
  finished: Type.Optional(Type.Literal(true)),
});

export const setupChange = Type.Union([
  Type.Object({ finished: Type.Literal(true) }),
  Type.Object({ dismiss: nonEmpty }),
]);

// Null until the person pins or unpins a page.
export const pinnedPages = Type.Object({ pages: nullable(strings) });

export const pinnedPagesChange = Type.Object({ pages: strings });

// The models, by `provider/id`, a person starred, last picked, newest first,
// and keeps out of their pickers.
export const modelChoices = Type.Object({
  favorites: strings,
  recent: strings,
  hidden: strings,
});

export type ModelChoices = Wire<typeof modelChoices>;

export const accessTokenRequest = Type.Object({ name: Type.String() });

// A personal token for MCP clients (ADR 0035). Its secret is shown once.
export const accessToken = Type.Object({
  id: Type.String(),
  name: Type.String(),
  createdAt: Type.String(),
});

export type AccessToken = Wire<typeof accessToken>;

export const createdAccessToken = Type.Object({
  ...accessToken.properties,
  secret: Type.String(),
});

export const health = Type.Object({
  status: Type.String(),
  version: Type.String(),
  pi: Type.String(),
  // When this run of the server started, to tell it from the next.
  started: Type.String(),
});

const release = Type.Object({
  version: Type.String(),
  // Markdown.
  notes: Type.String(),
  url: Type.String(),
  publishedAt: nullable(Type.String()),
});

export type Release = Wire<typeof release>;

// The desktop app, a service pipoca installed, Homebrew, a container, or a
// command someone runs.
const runsAs = Type.Enum([
  "app",
  "service",
  "homebrew",
  "container",
  "command",
]);

export type RunsAs = Wire<typeof runsAs>;

// The Pipoca this server runs and what is newer (ADR 0092).
export const serverUpdate = Type.Object({
  version: Type.String(),
  runsAs,
  // False when server.checkForUpdates turns it off.
  checks: Type.Boolean(),
  checkedAt: nullable(Type.String()),
  // Why the last check failed, if it did.
  error: nullable(Type.String()),
  // The newest first.
  newer: Type.Array(release),
  // One of them raises the minor version, so its notes may ask for more than
  // an update.
  needsSteps: Type.Boolean(),
  // Whether the server can put the newest in place of itself.
  installs: Type.Boolean(),
  // Sessions mid-turn on the server's own runner, which a restart cuts off.
  running: Type.Integer(),
});

export type ServerUpdate = Wire<typeof serverUpdate>;

// The release the admin read about, and that they did what its notes ask.
export const updateRequest = Type.Object({
  version: Type.String(),
  stepsDone: Type.Optional(Type.Boolean()),
});

export const restartRequest = Type.Object({
  force: Type.Optional(Type.Boolean()),
});

// The text read and the version it had, so a write never overwrites a
// change made since.
export const configFileWrite = Type.Object({
  text: Type.String(),
  version: nullable(Type.String()),
});

const configEntry = Type.Object({
  name: Type.String(),
  locked: Type.Boolean(),
});

export const configFiles = Type.Object({
  root: Type.String(),
  files: Type.Array(configEntry),
});

export const configFile = Type.Object({
  ...configEntry.properties,
  text: Type.String(),
  version: nullable(Type.String()),
});

export type ConfigFile = Wire<typeof configFile>;

// A file in a Profile's folder.
export const profileEntry = Type.Object({
  path: Type.String(),
  size: Type.Integer(),
});

const trimmedUpTo = (most: number) =>
  Type.Refine(
    Type.String(),
    (value) => value.trim().length <= most,
    () => `must be at most ${String(most)} characters`,
  );

// A page of the team hub: the panels plugins give it, in order, each as
// "<plugin>/<panel>". Admins lay them out in pipoca.json (ADR 0067).
const hubPage = Type.Object({
  id: Type.String({ pattern: "^[a-z0-9][a-z0-9-]{0,39}$" }),
  title: Type.Refine(
    trimmedUpTo(60),
    (value) => value.trim() !== "",
    () => "must not be empty",
  ),
  panels: Type.Array(
    Type.String({ pattern: "^[a-z0-9][a-z0-9-]*/[A-Za-z0-9][A-Za-z0-9_-]*$" }),
    { maxItems: 30 },
  ),
});

export type HubPage = Wire<typeof hubPage>;

// Null until an admin lays out the hub, which then shows every panel on Home.
export const hubLayout = Type.Object({
  pages: nullable(
    Type.Refine(
      Type.Array(hubPage, { maxItems: 20 }),
      (pages) =>
        pages[0]?.id === "home" &&
        new Set(pages.map(({ id }) => id)).size === pages.length,
      () => 'must start with "home" and give each page its own id',
    ),
  ),
});

export type HubLayout = Wire<typeof hubLayout>;

// The team's own name, which admins set, or null while it has none.
export const teamName = Type.Object({ name: nullable(trimmedUpTo(60)) });

export type TeamName = Wire<typeof teamName>;

export const teamNameChange = Type.Partial(teamName);

// The team as the server reads it, with how many of its messages since its
// last turn Pi reads (ADR 0065).
export const teamView = Type.Object({
  ...teamName.properties,
  messagesRead: Type.Integer({ minimum: 1 }),
});

export type TeamView = Wire<typeof teamView>;

// The signed-in person's own account: the name people see and the username
// they're mentioned by, beside the name they sign in with, and the Environment their Sessions start in
// when they don't pick one.
export const account = Type.Object({
  ...user.properties,
  displayName: nullable(Type.String()),
  email: nullable(Type.String()),
  username: nullable(Type.String()),
  defaultEnvironment: nullable(Type.String()),
});

export type Account = Wire<typeof account>;

export const accountChange = Type.Object({
  displayName: Type.Optional(Type.String()),
  // Empty takes it off.
  email: Type.Optional(Type.String({ maxLength: 254 })),
  // Empty takes it off.
  username: Type.Optional(Type.String({ maxLength: 32 })),
  defaultEnvironment: Type.Optional(nullable(Type.String())),
});

export type AccountChange = Wire<typeof accountChange>;

// What admins set up for people who join (ADR 0063): the Environment
// template they get one from, the shared Profiles they pick from, and the
// setup steps they can't skip.
export const newcomers = Type.Object({
  template: nullable(Type.String()),
  profiles: Type.Array(Type.String(), { maxItems: 20 }),
  required: strings,
});

export type Newcomers = Wire<typeof newcomers>;

export const newcomersChange = Type.Partial(newcomers);
