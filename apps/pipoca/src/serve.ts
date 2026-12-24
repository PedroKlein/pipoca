import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ServerWebSocket } from "bun";
import { pluginSwitches, startPlugins } from "@pipoca/pluginhost";
import type { PluginDefinition } from "@pipoca/plugins";
import {
  type EventBus,
  eventBus,
  type Runtime,
  type ServerPart,
} from "@pipoca/plugins/host";
import {
  apiPath,
  type Clock,
  type Log,
  type RunsAs,
  systemClock,
  systemTimer,
  type Timer,
} from "@pipoca/protocol";
import { ProfileFolders, Profiles } from "@pipoca/profiles";
import { Sessions } from "@pipoca/sessions";
import {
  environmentTemplates,
  Environments,
  type EnvironmentsOptions,
  RunnerCredentials,
} from "@pipoca/environments";
import { People, SignIn } from "@pipoca/people";
import web from "@pipoca/web/index.html";
import { type AgentOptions, runAgent } from "@pipoca/runner";
import { binary, pipoca } from "./binary";
import { configFiles, configFolder } from "./config";
import { sessionDocs } from "./docs";
import { hubSettings } from "./hub";
import { newcomerSetup } from "./newcomers";
import { networkRouter } from "./network";
import { privateHostList } from "./private-hosts";
import { type RelayData, relayBroker } from "./relays";
import { releases } from "./releases";
import { setups } from "./setups";
import { serverConfig, useServerFor } from "./server-config";
import { teamSettings } from "./team";
import {
  buildPlugin,
  pluginFiles,
  readPluginFile,
  writePluginFile,
} from "./in-place";
import {
  type InstalledPlugin,
  install,
  newerThan,
  remove,
  reread,
  update,
} from "./installed";
import { latestCommit } from "@pipoca/repositories";
import { builtInDefinitions, builtInParts, definedManifest } from "./built-in";
import { installRelease } from "./updater";
import { webRoutes } from "./web-routes";
import { errorReply } from "./server/http/replies";
import { previewBroker } from "./previews";
import { webAppFile } from "./web-app";
import { baseProviders } from "./base-providers";
import { changeFeed, type Changes } from "./changes";
import { createApi } from "./server/http/api";
import { fromAddress, onBehalfOf } from "./server/http/router";
import type { PreviewData, SocketData, TerminalData } from "./sockets";
import { openStore, type Store } from "./sqlite/store";
import { terminalBroker } from "./terminals";

const updateCheckMs = 6 * 60 * 60_000;
const releaseCheckMs = 24 * 60 * 60_000;
const outboxSweepMs = 5000;

export interface ServeOptions {
  // 127.0.0.1 unless a proxy or other machines reach the server directly.
  readonly hostname?: string;
  readonly port: number;
  // Where people open the server, for the setup link, when that isn't where
  // it listens, such as behind a gateway.
  readonly url?: URL;
  readonly database: string;
  // Holds pipoca.json and the plugins' own config files (ADR 0039); a
  // config folder next to the database when unset.
  readonly configDir?: string;
  // A pipoca.json whose plugin keys win and stay read-only in Settings, such
  // as the one the Helm chart mounts (ADR 0063).
  readonly lockedConfig?: string;
  // Encrypts Environment secrets; a file next to the database when unset.
  readonly secretKey?: Buffer;
  // False leaves only the setup link and plugin logins, such as OIDC.
  readonly passwordLogin?: boolean;
  // One person's install (ADR 0053): it has one admin, named here, who signs
  // in through one-time links that `pipoca link` asks for over this socket.
  // Its server starts runners on its own machine, and makes an Environment
  // whose runner shares these folders while it has none.
  readonly solo?: {
    readonly name: string;
    readonly socket: string;
    readonly folders?: readonly string[];
    // The person's own Pi agent folder, which setup offers to bring.
    readonly piFolder?: string;
  };
  // Takes a client's address from the X-Forwarded-For entry the proxy in
  // front added. Only behind one, since without it anyone can send that
  // header and pick the address their failed sign-ins count against.
  readonly trustProxy?: boolean;
  // How the runner pool times polls, going offline and leases.
  readonly runners?: Pick<
    EnvironmentsOptions,
    "pollWaitMs" | "offlineAfterMs" | "leaseMs"
  >;
  readonly agent?: Omit<
    AgentOptions,
    "server" | "credential" | "binary" | "log" | "signal"
  >;
  // What plugins that start runners on this machine run, the pipoca binary
  // unless it says.
  readonly command?: readonly string[];
  // The environment plugins read, the server's own unless it says.
  readonly env?: Readonly<Record<string, string | undefined>>;
  // False leaves out the built-in plugins.
  readonly builtIns?: boolean;
  // Plugins besides the built-in ones, by their definitions or server parts.
  readonly definitions?: readonly PluginDefinition[];
  readonly servers?: readonly ServerPart[];
  readonly disabledPlugins?: readonly string[];
  // The plugins folder and what was found in it (ADR 0022).
  readonly installed?: {
    readonly root: string;
    readonly plugins: readonly InstalledPlugin[];
  };
  // Exits so that whatever runs the server starts it again. Without it the
  // server can't restart itself.
  readonly restart?: () => void;
  // Where Pipoca's releases are listed, and how this server was put here.
  // Without it the server doesn't look for a newer one.
  readonly updates?: {
    readonly releases: string;
    readonly runsAs: RunsAs;
    // Where their files are, whose key signs them, and the binary a new one
    // replaces. Only for a server that may update itself.
    readonly install?: {
      readonly downloads: string;
      readonly publicKey: string;
      readonly binary: string;
    };
  };
  // Seconds a connection may go quiet before the server closes it; 30 when
  // unset.
  readonly idleTimeout?: number;
  // The clock leases, tokens and stored times follow, and the timer plugins'
  // schedules wake by; the system's when unset.
  readonly clock?: Clock;
  readonly timer?: Timer;
  // The event bus and change feed the kernel and plugins publish on; new
  // ones when unset.
  readonly events?: EventBus;
  readonly changes?: Changes;
  readonly log: Log;
}

export function serve(options: ServeOptions): {
  readonly url: URL;
  readonly stop: () => Promise<void>;
} {
  // A server on an in-memory database keeps nothing, its config included.
  const configDir =
    options.configDir ??
    (options.database === ":memory:"
      ? mkdtempSync(join(tmpdir(), "pipoca-config-"))
      : join(dirname(options.database), "config"));

  const config = configFolder(configDir, options.log, options.lockedConfig);

  const profiles = new ProfileFolders(
    join(configDir, "profiles"),
    options.log,
    {
      seal: (text, context) => store.profileKeys.seal(text, context),
      open: (sealed, context) => store.profileKeys.open(sealed, context),
    },
    join(configDir, "base"),
    join(configDir, "people"),
  );

  const clock = options.clock ?? systemClock;

  // Which plugins are on, under "plugins" in pipoca.json.
  const switches = pluginSwitches(config("plugins"), options.log);

  const folder = options.installed;
  const installed = folder?.plugins ?? [];
  let solo: Runtime["solo"];

  const runnersDir =
    options.database === ":memory:"
      ? mkdtempSync(join(tmpdir(), "pipoca-runners-"))
      : join(dirname(options.database), "runners");

  const blobsDir =
    options.database === ":memory:"
      ? mkdtempSync(join(tmpdir(), "pipoca-blobs-"))
      : join(dirname(options.database), "blobs");

  const pluginsDataDir =
    options.database === ":memory:"
      ? mkdtempSync(join(tmpdir(), "pipoca-plugins-"))
      : join(dirname(options.database), "plugins");

  // The server listens only after its plugins register.
  const runtime = (): Runtime => ({
    command: options.command ?? pipoca,
    get serverUrl() {
      return server.url.href;
    },
    dataDir: runnersDir,
    ...(solo !== undefined && { solo }),
  });

  const builtIns = options.builtIns !== false;

  const ownServers = [
    ...(builtIns ? builtInParts : []),
    ...(options.servers ?? []),
  ];

  const ownDefinitions = [
    ...new Set([
      ...(builtIns ? builtInDefinitions : []),
      ...(options.definitions ?? []),
      ...(options.servers ?? []).map(({ plugin }) => plugin),
    ]),
  ];

  const definitions = [
    ...ownDefinitions,
    ...installed.flatMap(({ definition }) =>
      definition === undefined ? [] : [definition],
    ),
  ];

  const defined = ownDefinitions.map(definedManifest);

  const known = [...defined, ...installed.map(({ manifest }) => manifest)];

  const onByDefault = (name: string): boolean => {
    const defaultOn = definitions.find(({ id }) => id === name)?.defaultOn;

    if (defaultOn === undefined) {
      return true;
    }

    const alone = options.solo !== undefined;

    return {
      always: true,
      solo: alone,
      team: !alone,
      // Unless it is in use already, such as a bot in the deploy file.
      never: config(name).get() !== undefined,
    }[defaultOn];
  };

  const enabled = [
    ...defined
      .map(({ id }) => id)
      .filter(
        (name) =>
          options.disabledPlugins?.includes(name) !== true &&
          (switches.get(name).personal ?? onByDefault(name)),
      ),
    ...installed.flatMap(({ manifest: { id }, on }) => (on ? [id] : [])),
  ];

  const store = openStore(
    options.database,
    options.secretKey,
    profiles,
    clock,
    definitions
      .filter(({ id }) => enabled.includes(id))
      .map(({ id, schema, migrations }) => ({
        name: id,
        ...(schema !== undefined && { schema }),
        ...(migrations !== undefined && { migrations }),
      })),
  );

  // Until the plugins have registered, which can turn it off.
  let ownAgent = options.agent;

  const events =
    options.events ??
    eventBus((type, error) => {
      options.log("event listener failed", { type, error: String(error) });
    });

  const feed = options.changes ?? changeFeed();

  const providers = baseProviders({
    base: () => profiles.base?.files(),
    store: store.baseProviders,
    command: pipoca,
    dir: tmpdir(),
    timer: options.timer ?? systemTimer,
    // As a runner installs a Profile's package with its Session owner's.
    gitLogins: (repository) => {
      const session = {
        actsAs: null,
        proposes: false,
        workspace: { kind: "clone", repository, branch: "" },
      } as const;

      const editor = store.profiles.baseEditor();

      const own =
        editor === undefined
          ? []
          : pluginHost.gitLogins(`person:${editor}`, session);

      return [
        ...own,
        ...pluginHost
          .gitLogins("team", session)
          .filter(({ host }) => !own.some((login) => login.host === host)),
      ];
    },
    changed: () => {
      feed.publish("environments");
    },
    log: options.log,
  });

  // An edit to the base Profile can change the providers it adds.
  const changes: Changes = {
    ...feed,
    publish: (topic) => {
      feed.publish(topic);

      if (topic === "profiles") {
        providers.check();
      }

      if (topic === "environments" || topic === "private-hosts") {
        network.sweep();
      }
    },
  };

  const templates = environmentTemplates(
    config("templates"),
    options.log,
    definitions
      .filter(({ adminTemplateKey }) => adminTemplateKey === true)
      .map(({ id }) => id),
  );

  const ownConfig = serverConfig(config("server"), options.log);
  const team = teamSettings(config("team"), options.log);
  const privateHosts = privateHostList(config("privateHosts"), options.log);

  const environments: Environments = new Environments(store.environments, {
    ...options.runners,
    clock,
    templates: () => templates.list(),
    offeredModels: (environment, userId) =>
      pluginHost.offeredModels(environment, userId),
    profileModels: (userId, forTeam) => userProfiles.models(userId, forTeam),
    startsRunners: (environment) => pluginHost.startsRunners(environment),
    privateHost: privateHosts.lists,
    sessions: () => ({
      running: (provider, runner) => sessions.running(provider, runner),
      inUse: (id) => sessions.inUse(id),
      removed: () => {
        changes.publish("sessions");
      },
    }),
    onlineChanged: (provider, runner) => {
      sessions.runnerChanged(provider, runner);
    },
    changed: () => {
      changes.publish("environments");
    },
  });

  const sessions: Sessions = new Sessions(store.sessions, environments, {
    clock,
    events: events.publish,
    changed: () => {
      changes.publish("sessions");
    },
    sessionPlugins: () => pluginHost.sessionPlugins(),
    offeredModels: (environment, userId) =>
      pluginHost.offeredModels(environment, userId),
    pluginProfile: (id) => pluginHost.profile(id),
    teamProfile: () => userProfiles.teamDefault(),
    gitLogins: (owner, session) => pluginHost.gitLogins(owner, session),
    teamMessagesRead: team.messagesRead,
    names: (person) => people.userById(person)?.name,
    hasAccess: (person) => people.hasAccess(person),
    log: options.log,
    timer: options.timer ?? systemTimer,
    docs: sessionDocs(
      folder === undefined
        ? []
        : installed.flatMap(({ manifest: { id }, on }) =>
            on ? [{ id, folder: join(folder.root, id) }] : [],
          ),
    ),
  });

  const pluginsStop = new AbortController();

  // Outside a cluster, the built-in runner's Environment is the first
  // person's (ADR 0049): made when the setup link, a sign-in or a solo
  // install makes them, and until then its runner polls for nothing.
  const ownEnvironment = (person: string): void => {
    if (ownAgent !== undefined) {
      store.environments.ensureEnvironment(ownAgent.provider, person);
    }
  };

  const peopleStore = {
    ...store.people,
    insertUser: (user: Parameters<typeof store.people.insertUser>[0]) => {
      store.people.insertUser(user);

      if (store.people.userCount() === 1) {
        ownEnvironment(user.id);
      }
    },
  };

  const people = new People(peopleStore, {
    clock,
    ...(options.solo && { solo: options.solo.name }),
  });

  const signIn = new SignIn(people, peopleStore, {
    clock,
    ...(options.passwordLogin !== undefined && {
      passwordLogin: options.passwordLogin,
    }),
    sessionDays: () => ownConfig().sessionDays,
  });

  const runners = new RunnerCredentials(store.credentials, {
    clock,
    runnerTokenDays: () => ownConfig().runnerTokenDays,
    mayJoin: (ownerId) => ownerId === "team" || people.hasAccess(ownerId),
    ownerOf: (provider) =>
      environments.all().find((each) => each.provider === provider)?.ownerId,
  });

  const auth = { people, signIn, runners };
  const relays = relayBroker(auth, options.log);

  const network = networkRouter({
    relays,
    privateHosts,
    environments,
    log: options.log,
  });

  if (
    options.solo !== undefined &&
    store.environments.environments().length === 0
  ) {
    solo = thisMachineEnvironment(store, options.solo.folders ?? []);
  }

  const userProfiles = new Profiles(profiles, store.profiles, {
    get: team.defaultProfile,
    set: team.setDefaultProfile,
  });

  userProfiles.markFollowers();

  const pluginHost = startPlugins(enabled, {
    definitions,
    servers: [
      ...ownServers,
      ...installed.flatMap(({ part }) => (part ? [part] : [])),
    ],
    url: () => options.url ?? server.url,
    ...(options.env && { env: options.env }),
    manifests: known,
    sessions,
    environments,
    network: (plugin) => network.of(plugin),
    runners: {
      token: (environment, runner) => runners.runnerToken(environment, runner),
      revoke: (environment, runner) => {
        runners.revokeRunner(environment, runner);
      },
    },
    events,
    changes: changes.publish,
    store: store.plugin,
    blobsDir,
    dataDir: pluginsDataDir,
    dataFailure: store.pluginFailure,
    resetData: store.resetPlugin,
    config,
    api: async (onBehalf, request) => api.handle(onBehalfOf(onBehalf, request)),
    auth: {
      users: () => people.users(),
      create: (name, admin) => people.createUser(name, admin),
      setAdmin: (userId, admin) => {
        people.changeRole(userId, admin);
      },
      refuse: (userId) => {
        people.refuse(userId);
      },
      invited: (token, address) => people.inviteFor(token, address),
      acceptInvite: (id) => {
        people.acceptInvite(id);
      },
      passwordLogin: () => signIn.passwordLogin,
      startSession: (userId, request) => {
        const user = people.userById(userId);

        return user === undefined || user.accessOff === true
          ? undefined
          : signIn.startSession(user, request);
      },
    },
    ...(folder && {
      installed: {
        plugins: installed,
        install: async (from, taken) => install(folder.root, from, taken),
        newer: async (id, credentials) =>
          newerThan(folder.root, id, credentials),
        update: async (id, version, credentials) =>
          update(folder.root, id, version, credentials),
        latest: latestCommit,
        remove: async (id) => remove(folder.root, id),
        reread: async (id) => reread(folder.root, id),
        files: async (id) => pluginFiles(folder.root, id),
        read: async (id, path) => readPluginFile(folder.root, id, path),
        write: async (id, path, content) =>
          writePluginFile(folder.root, id, path, content),
        build: async (id) => buildPlugin(folder.root, id),
      },
    }),
    mcpServers: (personId) => userProfiles.mcpServers(personId),
    switches,
    templates,
    buildsOn: (id) => profiles.buildsOn(id),
    baseProviders: () => providers.list(),
    profileFiles: {
      stacked: (personId, id, teamWork) =>
        teamWork && userProfiles.get(personId, id)?.ownerId !== "team"
          ? undefined
          : userProfiles.stacked(personId, id),
      write: (personId, id, teamWork, files) => {
        if (teamWork && userProfiles.get(personId, id)?.ownerId !== "team") {
          throw new Error(`no team Profile ${id}`);
        }

        const written = userProfiles.writeFiles(
          personId,
          id,
          new Map(
            Object.entries(files).map(([path, text]) => [
              path,
              Buffer.from(text),
            ]),
          ),
          people.userById(personId)?.admin === true,
        );

        if (!written.ok) {
          throw new Error(
            `the Profile ${id} can't be changed: ${written.reason}`,
          );
        }
      },
    },
    runtime,
    schedules: store.schedules,
    clock,
    timer: options.timer ?? systemTimer,
    signal: pluginsStop.signal,
    log: options.log,
  });

  // A Session on the server's own runner would share the server's files,
  // its sealing key among them, such as in a cluster's pod (ADR 0049).
  if (ownAgent !== undefined && pluginHost.replacesServerRunner()) {
    options.log("the server's own runner is off, since a plugin replaces it", {
      runner: ownAgent.provider,
    });

    ownAgent = undefined;
  }

  // Asked at start and a few times a day, since each check reaches every
  // installed plugin's repository.
  void pluginHost.checkUpdates();

  // The base may have changed while the server was down.
  providers.check();

  const checkingUpdates = setInterval(() => {
    void pluginHost.checkUpdates();
  }, updateCheckMs);

  const newReleases =
    options.updates &&
    releases({
      url: options.updates.releases,
      runsAs: options.updates.runsAs,
      enabled: () => ownConfig().checkForUpdates,
      now: clock.now,
      changed: () => {
        changes.publish("server");
      },
      log: options.log,
    });

  void newReleases?.check();

  const updating = options.updates?.install;

  const installUpdate =
    updating &&
    (async (version: string): Promise<void> =>
      installRelease(
        version,
        { binary: updating.binary, database: options.database, configDir },
        { ...updating, now: clock.now, log: options.log },
      ));

  const checkingReleases = setInterval(() => {
    void newReleases?.check();
  }, releaseCheckMs);

  const flushingOutbox = setInterval(() => {
    sessions.flushOutbox();
  }, outboxSweepMs);

  const api = createApi({
    people,
    signIn,
    runners,
    sessions,
    environments,
    profiles: userProfiles,
    plugins: pluginHost,
    setups: setups(clock.now, folder?.root),
    changes,
    clock,
    checkStore: store.check,
    log: options.log,
    url: options.url,
    releases: newReleases,
    install: installUpdate,
    restart: options.restart && {
      busy: () =>
        sessions
          .list()
          .filter(
            ({ provider, runner, status }) =>
              (status === "starting" || status === "running") &&
              ((provider === ownAgent?.provider &&
                runner === ownAgent.provider) ||
                environments.stopsWithServer(provider)),
          ).length,
      now: options.restart,
    },
    templates,
    config: configFiles(configDir, options.lockedConfig),
    hub: hubSettings(config("hub"), options.log),
    newcomers: newcomerSetup(config("newcomers"), options.log),
    piFolder: options.solo?.piFolder,
    privateHosts,
    network,
    team,
    serverFor: {
      usedBy: () => ownConfig().usedBy,
      use: (usedBy) => {
        useServerFor(config("server"), usedBy);
      },
      solo: options.solo !== undefined,
    },
  });

  const terminals = terminalBroker(sessions, auth, options.log);

  const siteHosts = new Set([
    ...loopback,
    ...(options.url ? [options.url.hostname] : []),
    ...(options.hostname === undefined || wildcards.has(options.hostname)
      ? []
      : [options.hostname]),
  ]);

  const previews = previewBroker({
    sessions,
    auth,
    siteHosts,
    secure: options.url?.protocol === "https:",
    timer: options.timer ?? systemTimer,
    log: options.log,
  });

  const own = async (
    request: Request,
    bunServer: Bun.Server<SocketData>,
  ): Promise<Response | undefined> => {
    const { pathname } = new URL(request.url);
    if (pathname === "/") {
      // The page passes through as sent, compressed when the browser accepts it.
      return fetch(new URL(webPath, bunServer.url), {
        headers: {
          "accept-encoding":
            request.headers.get("accept-encoding") ?? "identity",
        },
        decompress: false,
      });
    }

    const appFile = request.method === "GET" ? webAppFile(pathname) : undefined;

    if (appFile !== undefined) {
      return appFile;
    }

    if (!fromThisSite(request, siteHosts, api.readBySandbox(request))) {
      return errorReply(
        403,
        "forbidden",
        "Requests from another site aren't allowed.",
      );
    }

    const upgraded =
      relays.upgrade(request, bunServer) ??
      terminals.upgrade(request, bunServer) ??
      previews.upgrade(request, bunServer);

    if (upgraded === "upgraded") {
      return undefined;
    }

    const router = api;

    if (router.takesLong(request)) {
      bunServer.timeout(request, 0);
    }

    return (
      upgraded ??
      previews.open(request) ??
      router.handle(
        fromAddress(
          clientAddress(request, bunServer, options.trustProxy === true),
          request,
        ),
      )
    );
  };

  const server = Bun.serve<SocketData>({
    hostname: options.hostname ?? "127.0.0.1",
    port: options.port,
    // Without development, Bun shares the port with another server by default.
    reusePort: false,
    idleTimeout: options.idleTimeout ?? 30,
    development: false,
    routes: webRoutes(web, webPath),
    fetch: async (request, bunServer) => {
      const preview = await previews.visit(request, bunServer);
      if (preview === "upgraded") {
        return undefined;
      }

      if (preview !== undefined) {
        return preview;
      }

      const reply = await own(request, bunServer);

      if (reply !== undefined) {
        framedOnlyHere(reply.headers);
      }

      return reply;
    },
    websocket: {
      open: (ws) => {
        if (isRelay(ws)) {
          relays.websocket.open(ws);
        } else if (isPreview(ws)) {
          previews.websocket.open(ws);
        } else if (isTerminal(ws)) {
          terminals.websocket.open(ws);
        }
      },
      message: (ws, message) => {
        if (isRelay(ws)) {
          relays.websocket.message(ws, message);
        } else if (isPreview(ws)) {
          previews.websocket.message(ws, message);
        } else if (isTerminal(ws)) {
          terminals.websocket.message(ws, message);
        }
      },
      close: (ws, code, reason) => {
        if (isRelay(ws)) {
          relays.websocket.close(ws, code, reason);
        } else if (isPreview(ws)) {
          previews.websocket.close(ws, code, reason);
        } else if (isTerminal(ws)) {
          terminals.websocket.close(ws, code, reason);
        }
      },
    },
  });

  options.log("server listening", { url: server.url.href });

  const links =
    options.solo &&
    soloSocket(options.solo.socket, {
      link: () =>
        new URL(
          apiPath("auth.link", { params: { token: signIn.link() } }),
          options.url ?? server.url,
        ),
      runner: (name) => {
        const [owner] = people.users();

        if (owner === undefined) {
          throw new Error("a solo install has no user yet");
        }

        store.environments.ensureEnvironment(name, owner.id);

        return runners.runnerToken(name, name);
      },
    });

  if (signIn.setupToken !== undefined) {
    options.log("open the setup link to create the first user", {
      link: new URL(`/#setup/${signIn.setupToken}`, options.url ?? server.url)
        .href,
    });
  }

  const agentStop = new AbortController();

  const [firstPerson] = people.users();

  if (firstPerson !== undefined) {
    ownEnvironment(firstPerson.id);
  }

  // The built-in provider is the same agent a laptop runs, talking to this
  // server over loopback, so both providers share one tested path.
  const agent =
    ownAgent &&
    runAgent({
      binary,
      ...ownAgent,
      server: server.url.href,
      credential: {
        token: runners.ownRunnerToken(ownAgent.provider, ownAgent.provider),
      },
      log: options.log,
      signal: agentStop.signal,
    });

  return {
    url: server.url,
    stop: async () => {
      clearInterval(checkingUpdates);
      clearInterval(checkingReleases);
      clearInterval(flushingOutbox);
      sessions.close();
      agentStop.abort();
      pluginsStop.abort();
      await providers.stop();
      await agent;
      await links?.stop(true);
      relays.close();
      network.close();
      await server.stop(true);
      environments.close();
      store.close();
      options.log("server stopped");
    },
  };
}

// The socket is made for the server's own system user only, so only they get
// a link that signs a browser in, or a token that joins a machine of theirs
// as the runner of its own Environment, as `pipoca connect` does.
function soloSocket(
  socket: string,
  answers: {
    readonly link: () => URL;
    readonly runner: (name: string) => string;
  },
): Bun.Server<undefined> {
  mkdirSync(dirname(socket), { recursive: true, mode: 0o700 });
  rmSync(socket, { force: true });

  const umask = process.umask(0o077);

  try {
    return Bun.serve({
      unix: socket,
      fetch: (request) => {
        const url = new URL(request.url);
        const name = url.searchParams.get("name") ?? "";

        if (request.method !== "POST") {
          return new Response(null, { status: 404 });
        }

        if (url.pathname === "/link") {
          return Response.json({ url: answers.link().href });
        }

        if (url.pathname === "/runner" && /^[\w.-]{1,64}$/.test(name)) {
          return Response.json({ token: answers.runner(name) });
        }

        return new Response(null, { status: 404 });
      },
    });
  } finally {
    process.umask(umask);
  }
}

// A proxy adds the address it saw to the end of the header, after whatever
// the client sent.
function clientAddress(
  request: Request,
  server: Bun.Server<SocketData>,
  trustProxy: boolean,
): string {
  const forwarded = trustProxy
    ? request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim()
    : undefined;

  if (forwarded !== undefined && forwarded !== "") {
    return forwarded;
  }

  return server.requestIP(request)?.address ?? "";
}

function isPreview(
  ws: ServerWebSocket<SocketData>,
): ws is ServerWebSocket<PreviewData> {
  return ws.data.kind === "preview";
}

function isRelay(
  ws: ServerWebSocket<SocketData>,
): ws is ServerWebSocket<RelayData> {
  return ws.data.kind === "relay";
}

function isTerminal(
  ws: ServerWebSocket<SocketData>,
): ws is ServerWebSocket<TerminalData> {
  return ws.data.kind === "terminal";
}

// Bun matches routes before fetch and on every host, and answers them
// without the headers fetch adds, so the web UI can't be a route at "/",
// where a preview's own page is. Only "/" knows its path, so a page on
// another site can't frame it.
const webPath = `/__pipoca/web/${randomUUID()}`;

const loopback = ["127.0.0.1", "localhost", "[::1]"];
const wildcards = new Set(["0.0.0.0", "::", "[::]"]);

// Runners carry a token and reach the server under any name, such as Docker's
// host.docker.internal or a cluster Service's. A browser page sends an Origin.
// Pages are refused under names the server doesn't go by, so one that rebinds
// its own name to the server can't even try passwords (ADR 0033).
function fromThisSite(
  request: Request,
  hosts: ReadonlySet<string>,
  sandboxed: boolean,
): boolean {
  const host = request.headers.get("host") ?? "";
  const origin = request.headers.get("origin");

  const { pathname } = new URL(request.url);

  // Health checks, such as Kubernetes probes, use the pod's own address.
  if (pathname === "/healthz") {
    return true;
  }

  if (pathname.startsWith("/runner/")) {
    return origin === null;
  }

  return (
    URL.canParse(`http://${host}`) &&
    hosts.has(new URL(`http://${host}`).hostname) &&
    (origin === null ||
      (origin === "null" && sandboxed) ||
      (URL.canParse(origin) && new URL(origin).host === host))
  );
}

// The Environment a new solo install starts with, its runner on this machine.
function thisMachineEnvironment(
  store: Store,
  folders: readonly string[],
): Runtime["solo"] {
  const provider = "this-machine";
  const [owner] = store.people.users();

  if (owner === undefined) {
    return undefined;
  }

  store.environments.ensureEnvironment(provider, owner.id);

  const created = store.environments
    .environments()
    .find((environment) => environment.provider === provider);

  if (created === undefined) {
    return undefined;
  }

  store.environments.updateEnvironment({ ...created, name: "This machine" });

  return { environmentId: created.id, folders };
}

// Other sites never frame Pipoca. A document that runs in a sandbox, on an
// opaque origin, may be framed by Pipoca's own pages, such as an artifact
// (ADR 0078), and so may a PDF, which browsers don't show in a sandbox and
// which runs no page scripts.
function framedOnlyHere(headers: Headers): void {
  const policy = headers.get("content-security-policy");

  if (policy !== null && /(^|;)\s*sandbox\b/.test(policy)) {
    headers.set("content-security-policy", `${policy}; frame-ancestors 'self'`);
    headers.set("x-frame-options", "SAMEORIGIN");

    return;
  }

  if (headers.get("content-type") === "application/pdf") {
    headers.set("content-security-policy", "frame-ancestors 'self'");
    headers.set("x-frame-options", "SAMEORIGIN");

    return;
  }

  headers.set("content-security-policy", "frame-ancestors 'none'");
  headers.set("x-frame-options", "DENY");
}
