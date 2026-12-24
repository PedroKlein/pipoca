import { basename } from "node:path";
import { isRecord } from "./record";

// Something in a Profile's files that runs on the machine of a Session.
export interface RunsCode {
  readonly kind: "package" | "extension" | "script" | "server" | "command";
  readonly path: string;
  // The package, command or MCP server. A file has only its path.
  readonly what?: string;
}

type Files = ReadonlyMap<string, Buffer>;

const code =
  /\.(?:[cm]?[jt]sx?|sh|bash|zsh|fish|py|rb|pl|php|ps1|lua|wasm|node|so|dylib|exe)$/i;

// The settings Pi runs or loads as programs.
const programs = ["npmCommand", "shellPath", "shellCommandPrefix"];

export function runsCode(files: Files): readonly RunsCode[] {
  return [...files].flatMap(([path, content]) => {
    if (path === "settings.json") {
      return fromSettings(path, jsonOf(content));
    }

    if (path === "mcp.json") {
      return fromServers(path, jsonOf(content));
    }

    if (path === "models.json") {
      return commandsIn(path, jsonOf(content));
    }

    if (path.startsWith("extensions/") || basename(path) === "package.json") {
      return [{ kind: "extension" as const, path }];
    }

    return code.test(path) || content.subarray(0, 2).toString() === "#!"
      ? [{ kind: "script" as const, path }]
      : [];
  });
}

// Whether taking the new files can run something the old ones didn't.
export function runsNewCode(before: Files, after: Files): boolean {
  const known = new Set(runsCode(before).map(keyOf));

  return runsCode(after).some(
    (each) =>
      !known.has(keyOf(each)) ||
      (each.what === undefined &&
        before.get(each.path)?.equals(after.get(each.path) ?? Buffer.of()) !==
          true),
  );
}

function keyOf({ kind, path, what }: RunsCode): string {
  return JSON.stringify([kind, path, what]);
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
        ? [{ kind: "package" as const, path, what: source }]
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
      isRecord(server) && server["command"] !== undefined
        ? [
            {
              kind: "server" as const,
              path,
              what: `${name}: ${[server["command"], server["args"] ?? []].flat().map(textOf).join(" ")}`,
            },
          ]
        : [],
    ),
    ...commandsIn(path, value),
  ];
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

function jsonOf(content: Buffer): unknown {
  try {
    return JSON.parse(content.toString("utf8"));
  } catch {
    return undefined;
  }
}
