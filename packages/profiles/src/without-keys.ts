import { looksRandom } from "@pipoca/repositories";
import { modelsIn, namesIn, withoutKeys } from "./model-keys";
import { isRecord } from "./record";

type Files = ReadonlyMap<string, Buffer>;

// A key written in a file, which a name replaced.
export interface ReplacedKey {
  readonly path: string;
  // The MCP server it is for.
  readonly server?: string;
  readonly as: string;
}

const secret = /auth|cookie|credential|key|passw|pwd|secret|token|(?:^|_)pat$/i;

// A header can hold a key under any name, and these never do.
const plainHeader = /^(?:accept|accept-.*|content-type|user-agent)$/i;

// A Profile's files as others may have them: a name such as ${LINEAR_TOKEN},
// which Pi reads from the Environment's variables, in place of each key of a
// model provider or MCP server (ADR 0091).
export function sharedFiles(files: Files): {
  readonly files: Files;
  readonly replaced: readonly ReplacedKey[];
} {
  const next = new Map(files);
  const replaced: ReplacedKey[] = [];

  const models = files.get("models.json");

  if (models !== undefined && modelsIn(models) !== undefined) {
    const { content, keys } = withoutKeys(models, (key) => key);

    next.set("models.json", content);

    replaced.push(
      ...Object.keys(keys).map((as) => ({ path: "models.json", as })),
    );
  }

  const servers = files.get("mcp.json");

  if (servers !== undefined) {
    const named = withoutTokens(servers);

    next.set("mcp.json", named.content);

    replaced.push(
      ...named.replaced.map((each) => ({ path: "mcp.json", ...each })),
    );
  }

  return { files: next, replaced };
}

function withoutTokens(content: Buffer): {
  readonly content: Buffer;
  readonly replaced: readonly {
    readonly server: string;
    readonly as: string;
  }[];
} {
  const config = parsed(content);
  const servers = config?.["mcpServers"];

  if (config === undefined || !isRecord(servers)) {
    return { content, replaced: [] };
  }

  const taken = new Set(namesIn(content));
  const replaced: { server: string; as: string }[] = [];

  const nameFor = (server: string, wanted: string): string => {
    const base = wanted
      .replace(/\W+/g, "_")
      .replace(/^(?=\d)/, "_")
      .toUpperCase();

    let as = base;

    for (let n = 2; taken.has(as); n++) {
      as = `${base}_${String(n)}`;
    }

    taken.add(as);
    replaced.push({ server, as });

    return `\${${as}}`;
  };

  const named = (
    server: string,
    values: unknown,
    holdsKey: (key: string, value: string) => boolean,
    nameOf: (key: string) => string,
  ): unknown =>
    isRecord(values)
      ? Object.fromEntries(
          Object.entries(values).map(([key, value]) => {
            if (
              typeof value !== "string" ||
              value === "" ||
              !holdsKey(key, value) ||
              value.startsWith("!") ||
              namesIn(Buffer.from(value)).length > 0
            ) {
              return [key, value];
            }

            const [scheme = ""] =
              /^(?:bearer|basic|token)\s+/i.exec(value) ?? [];

            return [key, `${scheme}${nameFor(server, nameOf(key))}`];
          }),
        )
      : values;

  const next = Object.fromEntries(
    Object.entries(servers).map(([name, server]) => [
      name,
      isRecord(server)
        ? {
            ...server,
            ...("env" in server && {
              env: named(
                name,
                server["env"],
                (key, value) => secret.test(key) || looksRandom(value),
                (key) => key,
              ),
            }),
            ...("headers" in server && {
              headers: named(
                name,
                server["headers"],
                (key) => !plainHeader.test(key),
                (key) => `${name}_${secret.test(key) ? "TOKEN" : key}`,
              ),
            }),
          }
        : server,
    ]),
  );

  return {
    content:
      replaced.length === 0
        ? content
        : Buffer.from(
            `${JSON.stringify({ ...config, mcpServers: next }, null, 2)}\n`,
          ),
    replaced,
  };
}

function parsed(content: Buffer): Record<string, unknown> | undefined {
  try {
    const config: unknown = JSON.parse(content.toString());

    return isRecord(config) ? config : undefined;
  } catch {
    return undefined;
  }
}
