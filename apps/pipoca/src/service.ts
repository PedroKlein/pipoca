import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";

// What one version before named services installed, for every command.
export const olderService = "pipoca";

export interface Service {
  readonly name: string;
  readonly path: string;
}

// Where each named unit lives and the commands that start and stop it, as a
// launchd agent on macOS and a systemd user unit elsewhere (ADR 0053).
interface Manager {
  readonly folder: string;
  readonly file: (name: string) => string;
  readonly nameOf: (file: string) => string | undefined;
  readonly unit: (
    name: string,
    command: readonly string[],
    environment: Readonly<Record<string, string>>,
  ) => string;
  readonly start: (name: string) => readonly (readonly string[])[];
  readonly stop: (name: string) => readonly (readonly string[])[];
}

function manager(): Manager {
  if (process.platform === "darwin") {
    const folder = join(homedir(), "Library", "LaunchAgents");
    const domain = `gui/${String(userInfo().uid)}`;
    const file = (name: string): string => `${launchdLabel(name)}.plist`;

    return {
      folder,
      file,
      nameOf: (each) =>
        each === "dev.pipoca.plist"
          ? olderService
          : /^dev\.pipoca\.(.+)\.plist$/.exec(each)?.[1],
      unit: launchdAgent,
      start: (name) => [
        ["launchctl", "bootstrap", domain, join(folder, file(name))],
      ],
      stop: (name) => [
        ["launchctl", "bootout", domain, join(folder, file(name))],
      ],
    };
  }

  const file = (name: string): string =>
    name === olderService ? "pipoca.service" : `pipoca-${name}.service`;

  return {
    folder: join(homedir(), ".config", "systemd", "user"),
    file,
    nameOf: (each) =>
      each === "pipoca.service"
        ? olderService
        : /^pipoca-(.+)\.service$/.exec(each)?.[1],
    unit: systemdUnit,
    start: (name) => [
      ["systemctl", "--user", "daemon-reload"],
      ["systemctl", "--user", "enable", "--now", file(name)],
    ],
    stop: (name) => [["systemctl", "--user", "disable", "--now", file(name)]],
  };
}

function launchdLabel(name: string): string {
  return name === olderService ? "dev.pipoca" : `dev.pipoca.${name}`;
}

// Runs the command at every login, and again whenever it exits with an
// error. Each name is one unit: installing it again replaces it, and units
// of other names keep running. It keeps the PATH it was installed from,
// since a login service starts with a bare one that misses tools such as
// docker. The unit can hold an agent's join key, so only its user may read
// it.
export async function installService(
  name: string,
  command: readonly string[],
  variables: Readonly<Record<string, string>>,
): Promise<string> {
  const { folder, file, unit, start, stop } = manager();
  const path = join(folder, file(name));
  const environment = { PATH: process.env["PATH"] ?? "", ...variables };

  await mkdir(dirname(path), { recursive: true });
  await runAll(stop(name), false);
  await rm(path, { force: true });
  await writeFile(path, unit(name, command, environment), { mode: 0o600 });
  await runAll(start(name), true);

  return path;
}

export async function stopService(name: string): Promise<void> {
  await runAll(manager().stop(name), false);
}

export async function startService(name: string): Promise<void> {
  await runAll(manager().start(name), true);
}

// Undefined when there was no unit of that name to remove.
export async function uninstallService(
  name: string,
): Promise<string | undefined> {
  const { folder, file, stop } = manager();
  const path = join(folder, file(name));

  if (!existsSync(path)) {
    return undefined;
  }

  await runAll(stop(name), false);
  await rm(path);

  return path;
}

export async function installedServices(): Promise<readonly Service[]> {
  const { folder, nameOf } = manager();
  const files = await readdir(folder).catch(() => []);

  return files
    .toSorted((a, b) => a.localeCompare(b))
    .flatMap((file) => {
      const name = nameOf(file);

      return name === undefined ? [] : [{ name, path: join(folder, file) }];
    });
}

export async function serviceCommands(): Promise<
  readonly { readonly name: string; readonly words: readonly string[] }[]
> {
  return Promise.all(
    (await installedServices()).map(async ({ name }) => ({
      name,
      words: (await serviceCommand(name)) ?? [],
    })),
  );
}

export async function serviceCommand(
  name: string,
): Promise<readonly string[] | undefined> {
  const { folder, file } = manager();

  const text = await readFile(join(folder, file(name)), "utf8").catch(
    () => undefined,
  );

  if (text === undefined) {
    return undefined;
  }

  const execStart = /^ExecStart=(.*)$/m.exec(text)?.[1];

  if (execStart !== undefined) {
    return [...execStart.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map(
      ([, quoted, plain]) =>
        quoted === undefined
          ? (plain ?? "").replaceAll("%%", "%")
          : quoted.replaceAll(/\\(.)/g, "$1").replaceAll("%%", "%"),
    );
  }

  const program =
    /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text)?.[1];

  return program === undefined
    ? undefined
    : [...program.matchAll(/<string>([^<]*)<\/string>/g)].map(([, word]) =>
        unxml(word ?? ""),
      );
}

async function runAll(
  commands: readonly (readonly string[])[],
  strict: boolean,
): Promise<void> {
  for (const command of commands) {
    const run = Bun.spawn([...command], {
      stdio: ["ignore", "ignore", strict ? "inherit" : "ignore"],
    });

    if ((await run.exited) !== 0 && strict) {
      throw new Error(`${command.join(" ")} failed`);
    }
  }
}

function systemdUnit(
  name: string,
  command: readonly string[],
  environment: Readonly<Record<string, string>>,
): string {
  const variables = Object.entries(environment).map(
    ([variable, value]) =>
      `Environment=${systemdWord(`${variable}=${value}`)}\n`,
  );

  return `[Unit]
Description=Pipoca (${name})
After=network-online.target

[Service]
${variables.join("")}ExecStart=${command.map(systemdWord).join(" ")}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;
}

// systemd expands % specifiers even inside quotes.
function systemdWord(word: string): string {
  const escaped = word.replaceAll("%", "%%");

  return /^[\w@+=:,./~%-]+$/.test(escaped)
    ? escaped
    : `"${escaped.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function launchdAgent(
  name: string,
  command: readonly string[],
  environment: Readonly<Record<string, string>>,
): string {
  const variables = Object.entries(environment).map(
    ([variable, value]) =>
      `    <key>${xml(variable)}</key>\n    <string>${xml(value)}</string>\n`,
  );

  const log = join(homedir(), "Library", "Logs", `pipoca-${name}.log`);

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${launchdLabel(name)}</string>
  <key>ProgramArguments</key>
  <array>
${command.map((word) => `    <string>${xml(word)}</string>`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${variables.join("")}  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`;
}

function xml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function unxml(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}
