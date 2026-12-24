import { hasExactVersion, packageIdentity } from "@pipoca/protocol";
import { InvalidProfile } from "./invalid";
import { isRecord } from "./record";
import { fetchedBy } from "./runs-code";

type Files = ReadonlyMap<string, Buffer>;

// The files with the exact versions the person set, for packages and for what
// MCP servers fetch. Throws InvalidProfile for a version of something else.
export function withVersions(
  files: Files,
  versions: Readonly<Record<string, string>>,
): Files {
  for (const [source, exact] of Object.entries(versions)) {
    if (
      !hasExactVersion(exact) ||
      packageIdentity(source) !== packageIdentity(exact)
    ) {
      throw new InvalidProfile(`${exact} isn't an exact version of ${source}`);
    }
  }

  const versionOf = (source: string): string =>
    Object.hasOwn(versions, source) ? (versions[source] ?? source) : source;

  const next = new Map(files);

  edit(next, "settings.json", (settings) =>
    Array.isArray(settings["packages"])
      ? {
          ...settings,
          packages: settings["packages"].map((pkg: unknown) => {
            if (typeof pkg === "string") {
              return versionOf(pkg);
            }

            return isRecord(pkg) && typeof pkg["source"] === "string"
              ? { ...pkg, source: versionOf(pkg["source"]) }
              : pkg;
          }),
        }
      : settings,
  );

  edit(next, "mcp.json", (config) =>
    isRecord(config["mcpServers"])
      ? {
          ...config,
          mcpServers: Object.fromEntries(
            Object.entries(config["mcpServers"]).map(([name, server]) => [
              name,
              isRecord(server) ? withFetched(server, versionOf) : server,
            ]),
          ),
        }
      : config,
  );

  return next;
}

function withFetched(
  server: Readonly<Record<string, unknown>>,
  versionOf: (source: string) => string,
): Readonly<Record<string, unknown>> {
  const fetched = fetchedBy(server);

  if (fetched === undefined) {
    return server;
  }

  const was = fetched.slice("npm:".length);
  const is = versionOf(fetched).slice("npm:".length);

  const swapped = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map((each: unknown) => (each === was ? is : each))
      : value;

  return {
    ...server,
    command: swapped(server["command"]),
    ...(server["args"] !== undefined && { args: swapped(server["args"]) }),
  };
}

// Leaves a file that nothing changed in as it was written.
function edit(
  files: Map<string, Buffer>,
  path: string,
  change: (
    value: Readonly<Record<string, unknown>>,
  ) => Readonly<Record<string, unknown>>,
): void {
  let value: unknown;

  try {
    value = JSON.parse(files.get(path)?.toString("utf8") ?? "");
  } catch {
    return;
  }

  if (!isRecord(value)) {
    return;
  }

  const next = change(value);

  if (JSON.stringify(next) !== JSON.stringify(value)) {
    files.set(path, Buffer.from(`${JSON.stringify(next, null, 2)}\n`));
  }
}
