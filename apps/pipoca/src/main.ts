#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { homedir, hostname, userInfo } from "node:os";
import {
  parseArgs,
  type ParseArgsConfig,
  type ParseArgsOptionsConfig,
} from "node:util";
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { main as piMain } from "@earendil-works/pi-coding-agent";
import { installPackage, listProviders } from "@pipoca/sessionhost";
import { JoinRefused, runAgent, runSessionProcess } from "@pipoca/runner";
import { binary, pipoca } from "./binary";
import {
  connectFolder,
  dataFolder,
  runnerFolder,
  safeName,
} from "./data-folder";
import { fauxModels } from "./faux";
import { help, overview, version } from "./help";
import { installedTurnedOn } from "./config";
import { installedPlugins } from "./installed";
import { unpackPiFiles } from "./pi-files";
import { realPath } from "./real-path";
import { runsAs } from "./runs-as";
import { releaseKey } from "./signature";
import { lastBackup, restoreBackup } from "./updater";
import { restartExitCode, supervise, supervised } from "./restart";
import { stderrLog } from "./log";
import { parseSecretKey } from "./sqlite/secret-box";
import { openInBrowser } from "./browser";
import { connect, releaseDownloads } from "./connect";
import { serve, type ServeOptions } from "./serve";
import {
  installedServices,
  installService,
  olderService,
  serviceCommand,
  serviceCommands,
  startService,
  stopService,
  uninstallService,
} from "./service";
import { errorText, hostPortOf, type ProfileFiles } from "@pipoca/protocol";

const dataRoot = dataFolder();

// What gitCredentials sets for git to sign in to each host.
const gitLoginVariable =
  /^(?:PIPOCA_GIT_TOKEN_\d+|GH_TOKEN|GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+))$/;

// Pi resolves these sources itself and reads any other one as a local path.
const extensionSourcePrefixes = [
  "npm:",
  "git:",
  "github:",
  "http:",
  "https:",
  "ssh:",
  "builtin:",
  "file:",
];

// Pi imports its OAuth flows through a path a bundler can't follow, so a
// compiled binary would find none of them.
registerBunOAuthFlows();

const serverOptions = {
  supervise: { type: "boolean", default: false },
  host: { type: "string", default: "127.0.0.1" },
  url: { type: "string" },
  port: { type: "string", default: "7420" },
  database: { type: "string", default: join(dataRoot, "server.db") },
  "sso-only": { type: "boolean", default: false },
  "trust-proxy": { type: "boolean", default: false },
  solo: { type: "boolean", default: false },
  "config-dir": { type: "string" },
  "locked-config": { type: "string" },
  plugins: { type: "string" },
  provider: { type: "string" },
  "data-dir": { type: "string", default: join(dataRoot, "server") },
  folder: { type: "string", multiple: true, default: [] },
  extension: { type: "string", multiple: true, default: [] },
  "print-link": { type: "boolean", default: false },
} as const satisfies ParseArgsOptionsConfig;

const agentOptions = {
  name: { type: "string" },
  capacity: { type: "string" },
  "exit-when-idle": { type: "string" },
  session: { type: "string" },
  "session-binary": { type: "string" },
  server: { type: "string", default: "http://127.0.0.1:7420" },
  "data-dir": { type: "string" },
  folder: { type: "string", multiple: true, default: [] },
  extension: { type: "string", multiple: true, default: [] },
  reach: { type: "string", multiple: true, default: [] },
} as const satisfies ParseArgsOptionsConfig;

const connectOptions = {
  port: { type: "string", default: "7420" },
  "local-port": { type: "string", default: "7420" },
  "remote-pipoca": { type: "string", default: "pipoca" },
  "remote-database": { type: "string" },
  name: { type: "string", default: hostName() },
  "data-dir": { type: "string" },
  folder: { type: "string", multiple: true, default: [] },
  "no-open": { type: "boolean", default: false },
  "print-link": { type: "boolean", default: false },
} as const satisfies ParseArgsOptionsConfig;

const [command, ...rest] = process.argv.slice(2);
const helpFlags = ["-h", "--help"];

if (rest.length === 0 && command === "--version") {
  process.stdout.write(`${version}\n`);
  process.exit(0);
}

if (rest.length === 0 && helpFlags.includes(command ?? "")) {
  showHelp(undefined);
}

if (command === "help") {
  showHelp(rest[0]);
}

// Pi's own options pass through untouched, --help among them.
if (
  command?.startsWith("-") === false &&
  rest.some((arg) => helpFlags.includes(arg))
) {
  showHelp(command);
}

const shutdown = new AbortController();

// Extensions start a compiled host's own binary as Pi's CLI, as pi-subagents
// does for a background run. No pipoca command starts with an option.
const asPi = command?.startsWith("-") === true;

// Stay subscribed: signal-exit, which Pi loads, kills the process outright
// when it sees no other handler left for the signal. Pi's CLI has its own.
if (!asPi) {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      shutdown.abort();
    });
  }
}

// The desktop app and services start with no locale, and shells and tools then
// take every accented letter for several characters.
if (
  ["LC_ALL", "LC_CTYPE", "LANG"].every(
    (name) => (process.env[name] ?? "") === "",
  )
) {
  process.env["LC_CTYPE"] = process.platform === "darwin" ? "UTF-8" : "C.UTF-8";
}

switch (command) {
  // A solo server whose runners start on this machine, opened in the browser
  // signed in (ADR 0053). One already running only opens.
  case "up":
  case "server": {
    const up = command === "up";

    const { values } = parsed({
      args: rest,
      options: serverOptions,
    });

    // A container has nothing that starts the server again in place, and
    // Kubernetes backs off from a container that keeps exiting.
    if (values.supervise) {
      const supervisor = supervise(
        [...pipoca, "server", ...rest.filter((arg) => arg !== "--supervise")],
        stderrLog("supervisor"),
      );

      shutdown.signal.addEventListener("abort", () => {
        void supervisor.stop();
      });

      process.exit(await supervisor.exited);
    }

    const solo = values.solo || up;
    const socket = linkSocket(values.database);

    if (up) {
      const running = await signInLink(socket).catch(() => undefined);
      if (running !== undefined) {
        openInBrowser(running, values["print-link"]);
        break;
      }
    }

    const folders =
      up && values.folder.length === 0 ? [process.cwd()] : values.folder;

    await checkFolders(folders);

    // Sessions of the built-in runner inherit the environment.
    const secretKey = process.env["PIPOCA_SECRET_KEY"];
    delete process.env["PIPOCA_SECRET_KEY"];

    const log = stderrLog("server");

    // Bun exits on a rejection nothing handles, which would drop every
    // Session stream for one plugin's stray promise (spec 2.8a).
    process.on("unhandledRejection", (reason) => {
      log("unhandled rejection", { error: String(reason) });
    });

    const pluginsRoot = absolutePath(
      values.plugins ?? join(dirname(values.database), "plugins"),
    );

    const configDir = absolutePath(
      values["config-dir"] ?? join(dirname(values.database), "config"),
    );

    const lockedConfig =
      values["locked-config"] === undefined
        ? undefined
        : absolutePath(values["locked-config"]);

    const database =
      values.database === ":memory:"
        ? values.database
        : absolutePath(values.database);

    const ranAs = runsAs(
      process.env,
      // From source, the executable is Bun's.
      pipoca.length === 1 &&
        (await serverServices()).some(
          ({ executable, database: its }) =>
            its === database &&
            realPath(executable) === realPath(process.execPath),
        ),
    );

    let restarting: Promise<never> | undefined;

    const server = listen({
      hostname: values.host,
      ...(values.url !== undefined && { url: new URL(values.url) }),
      port: Number(values.port),
      database,
      configDir,
      ...(lockedConfig !== undefined && { lockedConfig }),
      passwordLogin: !values["sso-only"],
      trustProxy: values["trust-proxy"],
      ...(solo && {
        solo: {
          name: userInfo().username,
          socket,
          folders: folders.map(absolutePath),
          piFolder: absolutePath(
            process.env["PI_CODING_AGENT_DIR"] ??
              join(homedir(), ".pi", "agent"),
          ),
        },
      }),
      ...(secretKey !== undefined && { secretKey: parseSecretKey(secretKey) }),
      ...(values.provider !== undefined && {
        agent: {
          provider: values.provider,
          dataDir: absolutePath(values["data-dir"]),
          extensionPaths: values.extension.map(extensionSource),
          folders: values.folder,
        },
      }),
      installed: {
        root: pluginsRoot,
        plugins: await installedPlugins(
          pluginsRoot,
          log,
          installedTurnedOn(configDir, log, lockedConfig),
        ),
      },
      updates: {
        releases:
          process.env["PIPOCA_RELEASE_LIST"] ??
          "https://api.github.com/repos/PedroKlein/pipoca/releases?per_page=30",
        runsAs: ranAs,
        ...(ranAs === "service" && {
          install: {
            downloads: releaseDownloads,
            publicKey: releaseKey,
            binary: process.execPath,
          },
        }),
      },
      ...(supervised(process.env) && {
        restart: () => {
          restarting ??= server
            .stop()
            .then(() => process.exit(restartExitCode));
        },
      }),
      log,
    });

    shutdown.signal.addEventListener("abort", () => {
      void server.stop();
    });

    if (up) {
      openInBrowser(await signInLink(socket), values["print-link"]);
    }

    break;
  }

  case "agent": {
    const { values } = parsed({
      args: rest,
      options: agentOptions,
    });

    const reach = values.reach.map(hostPortOf);

    const capacity =
      values.capacity === undefined ? undefined : Number(values.capacity);

    const idleSeconds =
      values["exit-when-idle"] === undefined
        ? undefined
        : Number(values["exit-when-idle"]);

    // Sessions inherit the environment, and the key would let one join too.
    // A runner a plugin starts, such as a pod, gets a token instead.
    const key = process.env["PIPOCA_KEY"];
    const token = process.env["PIPOCA_TOKEN"];
    delete process.env["PIPOCA_KEY"];
    delete process.env["PIPOCA_TOKEN"];

    const credential = credentialOf(key, token);

    // A machine someone connects by hand runs with its own name and shares
    // the folder it starts in (ADR 0040). A runner a plugin starts names
    // itself and shares nothing it isn't told to.
    const name = values.name ?? (key === undefined ? undefined : hostName());

    const folders =
      values.folder.length > 0 || key === undefined
        ? values.folder
        : [process.cwd()];

    if (
      name === undefined ||
      credential === undefined ||
      reach.includes(undefined) ||
      (capacity !== undefined &&
        !(Number.isSafeInteger(capacity) && capacity > 0)) ||
      (idleSeconds !== undefined &&
        !(Number.isSafeInteger(idleSeconds) && idleSeconds > 0))
    ) {
      process.stderr.write(`${help(command) ?? overview()}\n`);
      process.exit(2);
    }

    await checkFolders(folders);

    const dataDir = absolutePath(
      values["data-dir"] ?? runnerFolder(dataRoot, values.server),
    );

    const fauxReply = process.env["PIPOCA_FAUX_REPLY"];

    await runAgent({
      binary,
      server: values.server,
      provider: name,
      credential,
      ...(capacity !== undefined && { capacity }),
      ...(idleSeconds !== undefined && { exitWhenIdleMs: idleSeconds * 1000 }),
      ...(values.session !== undefined && { session: values.session }),
      ...(values["session-binary"] !== undefined && {
        sessionBinary: absolutePath(values["session-binary"]),
      }),
      dataDir,
      extensionPaths: values.extension.map(extensionSource),
      folders,
      reach: reach.filter((each) => each !== undefined),
      ...(fauxReply !== undefined && {
        models: await fauxModels(fauxReply, join(dataDir, "faux-auth.json")),
      }),
      log: stderrLog("agent"),
      signal: shutdown.signal,
    }).catch((error: unknown) => {
      if (!(error instanceof JoinRefused)) {
        throw error;
      }

      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    });

    break;
  }

  case "connect": {
    const { values, positionals } = parsed({
      args: rest,
      allowPositionals: true,
      options: connectOptions,
    });

    const [host] = positionals;
    if (host === undefined || positionals.length > 1) {
      process.stderr.write(`${help(command) ?? overview()}\n`);
      process.exit(2);
    }

    const folders = values.folder.length > 0 ? values.folder : [process.cwd()];
    await checkFolders(folders);

    await connect({
      host,
      remotePort: Number(values.port),
      localPort: Number(values["local-port"]),
      remoteCommand: values["remote-pipoca"],
      ...(values["remote-database"] !== undefined && {
        remoteDatabase: values["remote-database"],
      }),
      name: values.name,
      folders: folders.map(absolutePath),
      dataDir: absolutePath(
        values["data-dir"] ?? connectFolder(dataRoot, host),
      ),
      signIn: signInMode(values["print-link"], values["no-open"]),
      log: stderrLog("connect"),
      signal: shutdown.signal,
    }).catch((error: unknown) => {
      process.stderr.write(`${String(error)}\n`);
      process.exit(1);
    });

    break;
  }

  // Runs `pipoca up`, `pipoca connect` or `pipoca agent` at every login, one
  // service for each server, so a solo server and runners of other servers
  // share a machine. A service opens no browser: `up` runs as the solo
  // server it starts, and `connect` with --no-open. Folders resolve against
  // where it was installed from, and an agent keeps the key it was installed
  // with.
  case "service": {
    const [action, what, ...options] = rest;

    if (action === "list" && what === undefined) {
      const services = await installedServices();

      process.stdout.write(
        services.length === 0
          ? "no service installed\n"
          : services.map(({ name, path }) => `${name}  ${path}\n`).join(""),
      );

      break;
    }

    if (
      action === "rollback" &&
      (what === undefined || what === "--yes") &&
      options.length === 0
    ) {
      await rollBack(what === "--yes");

      break;
    }

    if (action === "uninstall") {
      const services = await installedServices();

      const name =
        what ?? (services.length === 1 ? services[0]?.name : undefined);

      if (name === undefined && services.length > 1) {
        process.stderr.write(
          `name the service to remove: ${services.map((each) => each.name).join(", ")}\n`,
        );

        process.exit(2);
      }

      const removed =
        name === undefined ? undefined : await uninstallService(name);

      process.stdout.write(
        removed === undefined
          ? `no service ${name === undefined ? "" : `${name} `}installed\n`
          : `removed ${removed}\n`,
      );

      break;
    }

    const key = process.env["PIPOCA_KEY"];

    if (
      action !== "install" ||
      !(what === "up" || what === "connect" || what === "agent") ||
      (what === "agent" && key === undefined)
    ) {
      process.stderr.write(`${help(command) ?? overview()}\n`);
      process.exit(2);
    }

    const name = serviceName([what, ...options]);

    if (name === undefined) {
      process.stderr.write(`${help(command) ?? overview()}\n`);
      process.exit(2);
    }

    parsed({
      args: options,
      allowPositionals: what === "connect",
      options: {
        up: serverOptions,
        connect: connectOptions,
        agent: agentOptions,
      }[what],
    });

    const folders = options.includes("--folder")
      ? []
      : ["--folder", process.cwd()];

    const unit = {
      up: [...pipoca, "server", "--solo", ...folders, ...options],
      connect: [...pipoca, "connect", "--no-open", ...folders, ...options],
      agent: [...pipoca, "agent", ...folders, ...options],
    }[what];

    // The one service an older pipoca installed for any command gives way
    // only to the service that runs the same thing.
    const older = await serviceCommand(olderService);

    const olderName =
      older === undefined ? undefined : commandServiceName(older);

    if (olderName === name) {
      await uninstallService(olderService);
    }

    const path = await installService(name, unit, {
      ...(what === "up" && { PIPOCA_SUPERVISED: "1" }),
      ...(what === "agent" && key !== undefined && { PIPOCA_KEY: key }),
    });

    process.stdout.write(`installed ${path}\n`);

    const { username } = userInfo();

    if (
      process.platform === "linux" &&
      !existsSync(join("/var/lib/systemd/linger", username))
    ) {
      process.stdout.write(
        `It stops when you log out, unless lingering is on: loginctl enable-linger ${username}\n`,
      );
    }

    break;
  }

  case "session":
    await unpackPiFiles(stderrLog("session"));
    await runSessionProcess(binary, stderrLog("session"));
    break;

  // A solo server signs its person in through a one-time link that only the
  // server's own system user can ask for (ADR 0053).
  case "link": {
    const { values } = parsed({
      args: rest,
      options: {
        database: { type: "string", default: join(dataRoot, "server.db") },
        open: { type: "boolean", default: false },
        runner: { type: "string" },
      },
    });

    const socket = linkSocket(values.database);

    // `pipoca connect` asks for this over SSH, to join its machine.
    if (values.runner !== undefined) {
      process.stdout.write(
        `${await askSocket(socket, "runner", values.runner)}\n`,
      );

      break;
    }

    const url = await signInLink(socket).catch((error: unknown) => {
      process.stderr.write(
        `no solo server answers on this machine: ${String(error)}\n`,
      );

      process.exit(1);
    });

    process.stdout.write(`${url}\n`);

    if (values.open) {
      openInBrowser(url);
    }

    break;
  }

  // The agent runs this to install a Profile's package with the git logins of
  // the Session's owner, which only this process's environment holds.
  case "install-package": {
    const [dir, source] = rest;
    if (dir === undefined || source === undefined) {
      process.stderr.write("usage: pipoca install-package <dir> <source>\n");
      process.exit(2);
    }

    await installPackage(dir, source).catch((error: unknown) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : String(error)}\n`,
      );

      process.exit(1);
    });

    break;
  }

  // The server runs this to learn the providers its base Profile's packages
  // register, apart from itself so a package can't hang or crash it.
  case "list-providers": {
    const [dir] = rest;
    if (dir === undefined) {
      process.stderr.write("usage: pipoca list-providers <dir>\n");
      process.exit(2);
    }

    const profile = JSON.parse(
      await readFile(join(dir, "profile.json"), "utf8"),
    ) as ProfileFiles;

    // The git logins the server passed are set only while git installs, so
    // the packages' own code never reads them.
    const logins = Object.entries(process.env).filter(([name]) =>
      gitLoginVariable.test(name),
    );

    const setLogins = (on: boolean): void => {
      for (const [name, value] of logins) {
        if (on) {
          process.env[name] = value;
        } else {
          Reflect.deleteProperty(process.env, name);
        }
      }
    };

    setLogins(false);

    const install = async (into: string, source: string): Promise<void> => {
      setLogins(true);

      try {
        await installPackage(into, source);
      } finally {
        setLogins(false);
      }
    };

    await listProviders(dir, profile, stderrLog("providers"), install).then(
      async (listed) => {
        await writeFile(join(dir, "providers.json"), JSON.stringify(listed));

        // Extensions may have left work running, such as a timer.
        process.exit(0);
      },
    );

    break;
  }

  // BROWSER in a Session runs this to hand a URL to its Session host.
  case "open": {
    const [url] = rest;
    const pages = process.env["PIPOCA_PAGES"];
    if (url === undefined || pages === undefined) {
      process.stderr.write("usage: pipoca open <url>, inside a Session\n");
      process.exit(2);
    }

    const response = await fetch(pages, { method: "POST", body: url });
    process.exitCode = response.ok ? 0 : 1;
    break;
  }

  case undefined:
  default:
    if (asPi) {
      await unpackPiFiles(stderrLog("pi"));
      await piMain(process.argv.slice(2));
      break;
    }

    process.stderr.write(
      command === undefined
        ? `${overview()}\n`
        : `pipoca: unknown command ${command}\n\n${overview()}\n`,
    );

    process.exit(2);
}

// A topic that isn't a command is a mistake like any unknown command.
function showHelp(topic: string | undefined): never {
  if (topic === undefined) {
    process.stdout.write(`${overview()}\n`);
    process.exit(0);
  }

  const text = help(topic);
  if (text === undefined) {
    process.stderr.write(`pipoca: unknown command ${topic}\n\n${overview()}\n`);
    process.exit(2);
  }

  process.stdout.write(`${text}\n`);
  process.exit(0);
}

function linkSocket(database: string): string {
  return join(dirname(absolutePath(database)), "run", "pipoca.sock");
}

async function signInLink(socket: string): Promise<string> {
  return askSocket(socket, "link");
}

async function askSocket(
  socket: string,
  what: "link" | "runner",
  name = "",
): Promise<string> {
  const response = await fetch(
    `http://localhost/${what}?name=${encodeURIComponent(name)}`,
    { method: "POST", unix: socket },
  );

  if (!response.ok) {
    throw new Error(`the server refused: ${String(response.status)}`);
  }

  const answer = (await response.json()) as { url?: string; token?: string };

  return answer.url ?? answer.token ?? "";
}

// What the options say, or a plain word on the one that is wrong.
function parsed<T extends ParseArgsConfig>(
  config: T,
): ReturnType<typeof parseArgs<T>> {
  try {
    return parseArgs(config);
  } catch (error) {
    process.stderr.write(
      `${errorText(error)}\nRun pipoca ${command ?? ""} --help for its options.\n`,
    );

    process.exit(2);
  }
}

// A service is named for what it runs and for which server: up, connect-<ssh
// host> or agent-<server host>, and another --data-dir makes another agent
// of the same server.
function serviceName(args: readonly string[]): string | undefined {
  const [what, ...options] = args;

  if (what === "up") {
    return "up";
  }

  if (what === "connect") {
    const [host] = parseArgs({
      args: options,
      options: connectOptions,
      allowPositionals: true,
      strict: false,
    }).positionals;

    return host === undefined
      ? undefined
      : `connect-${safeName(host.split("@").at(-1) ?? host)}`;
  }

  if (what !== "agent") {
    return undefined;
  }

  const { values } = parseArgs({
    args: options,
    options: agentOptions,
    allowPositionals: true,
    strict: false,
  });

  const server =
    typeof values.server === "string" && URL.canParse(values.server)
      ? new URL(values.server).host
      : undefined;

  const dataDir = values["data-dir"];

  return server === undefined
    ? undefined
    : `agent-${safeName(server)}${typeof dataDir === "string" ? `-${safeName(basename(dataDir))}` : ""}`;
}

// The services that run a server, each with the database it keeps.
async function serverServices(): Promise<
  readonly {
    readonly name: string;
    readonly executable: string;
    readonly database: string;
  }[]
> {
  // Where launchd and systemd start a service.
  const folder = process.platform === "darwin" ? "/" : homedir();

  return (await serviceCommands())
    .filter(({ words }) => words[pipoca.length] === "server")
    .map(({ name, words }) => {
      const { database } = parseArgs({
        args: words.slice(pipoca.length + 1),
        options: { database: serverOptions.database },
        allowPositionals: true,
        strict: false,
      }).values;

      return {
        name,
        executable: words[0] ?? "",
        database: resolve(folder, String(database)),
      };
    });
}

// Puts back what the last update replaced (ADR 0092).
async function rollBack(sure: boolean): Promise<void> {
  const [service] = await serverServices();
  const backup = service && (await lastBackup(service.database));

  if (service === undefined || backup === undefined) {
    process.stderr.write("there is no update of a service to go back from\n");
    process.exit(1);
  }

  const { from, to, at } = backup;

  process.stdout.write(
    `This goes back from Pipoca ${to} to ${from}, with the database and the config folder as they were on ${new Date(at).toLocaleString()}. What happened in Pipoca since then is lost.\n`,
  );

  if (!sure && prompt("Type yes to go back:") !== "yes") {
    process.stdout.write("nothing changed\n");
    process.exit(1);
  }

  try {
    await stopService(service.name);
    await stopped(linkSocket(backup.database));
    await restoreBackup(backup);
  } finally {
    await startService(service.name);
  }

  process.stdout.write(`Pipoca ${from} runs again\n`);
}

// launchctl can answer before the server is gone.
async function stopped(socket: string): Promise<void> {
  for (let tries = 0; tries < 150; tries++) {
    const answers = await signInLink(socket).then(
      () => true,
      () => false,
    );

    if (!answers) {
      return;
    }

    await Bun.sleep(200);
  }

  throw new Error("the server didn't stop");
}

// The name of the service a unit's command runs, from the pipoca command on.
function commandServiceName(unit: readonly string[]): string | undefined {
  const at = unit.findIndex((word) =>
    ["server", "connect", "agent"].includes(word),
  );

  const [what, ...options] = unit.slice(at);

  if (at === -1 || what === undefined) {
    return undefined;
  }

  if (what === "server") {
    return options.includes("--solo") ? "up" : undefined;
  }

  return serviceName([what, ...options]);
}

// The first label of the host name, in the letters a runner name allows.
function hostName(): string {
  const [label = ""] = hostname().split(".");

  return label.replaceAll(/[^\w-]/g, "-").slice(0, 64) || "machine";
}

function credentialOf(
  key: string | undefined,
  token: string | undefined,
): { readonly key: string } | { readonly token: string } | undefined {
  if (key !== undefined) {
    return { key };
  }

  return token === undefined ? undefined : { token };
}

function listen(options: ServeOptions): ReturnType<typeof serve> {
  try {
    return serve(options);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") {
      throw error;
    }

    process.stderr.write(
      `Another program is using port ${String(options.port)}. Stop it, or pick another port with --port.\n`,
    );

    process.exit(1);
  }
}

// A typo in --folder would otherwise only show up as a failed session.
async function checkFolders(folders: readonly string[]): Promise<void> {
  for (const folder of folders) {
    const path = folder.startsWith("~/")
      ? join(homedir(), folder.slice(2))
      : folder;

    const info = await stat(path).catch(() => undefined);
    if (info?.isDirectory() !== true) {
      process.stderr.write(`folder does not exist: ${folder}\n`);
      process.exit(2);
    }
  }
}

// Git and Pi resolve a relative path against a Session's workspace or the home
// directory, not against the directory pipoca was started from.
function absolutePath(path: string): string {
  return resolve(
    path === "~" || path.startsWith("~/")
      ? join(homedir(), path.slice(1))
      : path,
  );
}

function extensionSource(source: string): string {
  return extensionSourcePrefixes.some((prefix) => source.startsWith(prefix))
    ? source
    : absolutePath(source);
}

function signInMode(
  print: boolean,
  noOpen: boolean,
): "open" | "print" | "none" {
  if (print) {
    return "print";
  }

  return noOpen ? "none" : "open";
}
