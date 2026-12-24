import { basename } from "node:path";
import { hasExactVersion, type RunsCode } from "@pipoca/protocol";
import { readable } from "@pipoca/repositories";
import { isRecord } from "./record";

type Files = ReadonlyMap<string, Buffer>;

const code =
  /\.(?:[cm]?[jt]sx?|sh|bash|zsh|fish|py|rb|pl|php|ps1|lua|wasm|node|so|dylib|exe)$/i;

// The settings Pi runs or loads as programs.
const programs = [
  "npmCommand",
  "shellPath",
  "shellCommandPrefix",
  "externalEditor",
  "selfUpdateCommand",
];

const readers = new Map([
  ["settings.json", fromSettings],
  ["mcp.json", fromServers],
  ["models.json", fromModels],
]);

export function runsCode(files: Files): readonly RunsCode[] {
  return [...files].flatMap(([path, content]) => {
    const reader = readers.get(path);

    if (reader !== undefined) {
      const value = jsonOf(content);

      return value === undefined
        ? [{ kind: "command" as const, path }]
        : reader(path, value);
    }

    if (path.startsWith("extensions/") || basename(path) === "package.json") {
      return [{ kind: "extension" as const, path }];
    }

    if (code.test(path) || content.subarray(0, 2).toString() === "#!") {
      return [{ kind: "script" as const, path }];
    }

    return readable(content) === undefined
      ? [{ kind: "unseen" as const, path }]
      : [];
  });
}

// Whether taking the new files can run something the old ones didn't, or
// connect to it.
export function runsNewCode(before: Files, after: Files): boolean {
  const known = new Set(runsCode(before).map(keyOf));

  return runsCode(after).some(
    (each) =>
      each.kind !== "unseen" &&
      (!known.has(keyOf(each)) ||
        (each.what === undefined &&
          before.get(each.path)?.equals(after.get(each.path) ?? Buffer.of()) !==
            true)),
  );
}

function keyOf({ kind, path, name, what, sent }: RunsCode): string {
  return JSON.stringify([kind, path, name, what, sent]);
}

function fromSettings(path: string, settings: unknown): readonly RunsCode[] {
  if (!isRecord(settings)) {
    return [];
  }

  const packages = Array.isArray(settings["packages"])
    ? settings["packages"]
    : [];

  const loaded = Array.isArray(settings["extensions"])
    ? settings["extensions"]
    : [];

  return [
    ...packages.flatMap((pkg: unknown) => {
      const source = isRecord(pkg) ? pkg["source"] : pkg;

      return typeof source === "string"
        ? [{ kind: "package" as const, path, what: source, ...loose(source) }]
        : [];
    }),
    ...loaded.map((each) => ({
      kind: "extension" as const,
      path,
      what: String(each),
    })),
    ...programs.flatMap((name) =>
      settings[name] === undefined
        ? []
        : [
            {
              kind: "command" as const,
              path,
              what: `${name}: ${textOf(settings[name])}`,
            },
          ],
    ),
    ...commandsIn(path, settings),
  ];
}

function fromServers(path: string, value: unknown): readonly RunsCode[] {
  const servers =
    isRecord(value) && isRecord(value["mcpServers"]) ? value["mcpServers"] : {};

  return [
    ...Object.entries(servers).flatMap(([name, server]) =>
      isRecord(server) && server["command"] === undefined
        ? remote(path, name, server["url"], server)
        : [],
    ),
    ...Object.entries(servers).flatMap(([name, server]) =>
      isRecord(server) && server["command"] !== undefined
        ? [
            {
              kind: "server" as const,
              path,
              name,
              what: commandLine(server),
              ...loose(fetchedBy(server)),
            },
          ]
        : [],
    ),
    ...commandsIn(path, value),
  ];
}

function fromModels(path: string, value: unknown): readonly RunsCode[] {
  const providers =
    isRecord(value) && isRecord(value["providers"]) ? value["providers"] : {};

  return [
    ...Object.entries(providers).flatMap(([name, provider]) =>
      isRecord(provider)
        ? remote(path, name, provider["baseUrl"], provider)
        : [],
    ),
    ...commandsIn(path, value),
  ];
}

function remote(
  path: string,
  name: string,
  url: unknown,
  settings: Readonly<Record<string, unknown>>,
): readonly RunsCode[] {
  if (url === undefined) {
    return [];
  }

  const { apiKey } = settings;

  // Pi reads a key written as only a variable's name from that variable.
  const sent = new Set([
    ...(typeof apiKey === "string" && /^[A-Z][A-Z0-9_]*$/.test(apiKey)
      ? [apiKey]
      : []),
    ...[...JSON.stringify(settings).matchAll(/\$\{?(\w+)/g)].flatMap(
      ([, variable]) => variable ?? [],
    ),
  ]);

  return [
    {
      kind: "remote",
      path,
      name,
      what: textOf(url),
      ...(sent.size > 0 && { sent: [...sent] }),
    },
  ];
}

function loose(source: string | undefined): { readonly unpinned?: string } {
  return source === undefined || hasExactVersion(source)
    ? {}
    : { unpinned: source };
}

// The npm package a server's command fetches each time it starts.
export function fetchedBy(
  server: Readonly<Record<string, unknown>>,
): string | undefined {
  const [program, ...args] = [server["command"], server["args"] ?? []]
    .flat()
    .filter((each) => typeof each === "string");

  const name =
    program !== undefined && ["npx", "bunx", "pnpx"].includes(basename(program))
      ? args.find((each) => !each.startsWith("-"))
      : undefined;

  return name === undefined ? undefined : `npm:${name}`;
}

function commandLine(server: Readonly<Record<string, unknown>>): string {
  const { command, args = [], env, cwd } = server;

  return [
    ...(env === undefined ? [] : [`env ${textOf(env)}`]),
    ...[command, args].flat().map(textOf),
    ...(cwd === undefined ? [] : [`in ${textOf(cwd)}`]),
  ].join(" ");
}

// Pi runs a value that starts with ! as a command, for a key or a header.
function commandsIn(path: string, value: unknown): readonly RunsCode[] {
  if (typeof value === "string") {
    return value.startsWith("!")
      ? [{ kind: "command", path, what: value }]
      : [];
  }

  return typeof value === "object" && value !== null
    ? Object.values(value).flatMap((each) => commandsIn(path, each))
    : [];
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

// As Pi reads it, so past a byte order mark. Undefined for what isn't JSON,
// which nobody can say is safe.
function jsonOf(content: Buffer): unknown {
  try {
    return JSON.parse(content.toString("utf8").replace(/^\uFEFF/, ""));
  } catch {
    return undefined;
  }
}
