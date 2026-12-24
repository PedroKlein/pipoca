import type { ModelInfo } from "@pipoca/protocol";
import { InvalidProfile } from "./invalid";
import { isRecord } from "./record";

// Seals what the server keeps of a Profile, with the server's key.
export interface KeyBox {
  readonly seal: (text: string, context: string) => string;
  readonly open: (sealed: string, context: string) => string;
}

export type ModelKeys = Readonly<Record<string, string>>;

const reference = /\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g;
const secretHeader = /auth|cookie|key|password|secret|token/i;

// Marks a key sealed on its way through a browser, which imports it.
const sealedMark = "pipoca-sealed:";

// A models.json with a name in place of each key written in it, and those
// keys by name. A key that is a command or names a variable already stays.
export function withoutKeys(
  content: Buffer,
  open: (sealed: string) => string,
): {
  readonly content: Buffer;
  readonly keys: ModelKeys;
} {
  const taken = new Set(namesIn(content));
  const keys: Record<string, string> = {};

  const changed = changedKeys(content, (written, about) => {
    const value = written.startsWith(sealedMark)
      ? open(written.slice(sealedMark.length))
      : written;

    const wanted = ["model", "key", ...about]
      .join("_")
      .replace(/\W+/g, "_")
      .toUpperCase();

    let name = wanted;

    for (let n = 2; taken.has(name); n++) {
      name = `${wanted}_${String(n)}`;
    }

    taken.add(name);
    keys[name] = value.replace(/\$([$!])/g, "$1");

    return `$${name}`;
  });

  return {
    content: Object.keys(keys).length === 0 ? content : changed,
    keys,
  };
}

// A models.json with each key written in it sealed, which withoutKeys opens.
export function withSealedKeys(
  content: Buffer,
  seal: (key: string) => string,
): Buffer {
  return changedKeys(content, (key) => `${sealedMark}${seal(key)}`);
}

function changedKeys(
  content: Buffer,
  change: (key: string, about: readonly string[]) => string,
): Buffer {
  const file = parsed(content);

  const changed = (value: string, about: readonly string[]): string =>
    value.startsWith("!") || namesOf(value).length > 0
      ? value
      : change(value, about);

  // A provider, or one of its models, which may have headers of its own.
  const entry = (value: unknown, about: readonly string[]): unknown => {
    if (!isRecord(value)) {
      return value;
    }

    const { apiKey, headers, models, modelOverrides } = value;

    return {
      ...value,
      ...(typeof apiKey === "string" && { apiKey: changed(apiKey, about) }),
      ...(isRecord(headers) && {
        headers: mapped(headers, (header, name) =>
          typeof header === "string" && secretHeader.test(name)
            ? changed(header, [...about, name])
            : header,
        ),
      }),
      ...(Array.isArray(models) && {
        models: models.map((model: unknown) =>
          entry(model, [
            ...about,
            isRecord(model) && typeof model["id"] === "string"
              ? model["id"]
              : "",
          ]),
        ),
      }),
      ...(isRecord(modelOverrides) && {
        modelOverrides: mapped(modelOverrides, (model, id) =>
          entry(model, [...about, id]),
        ),
      }),
    };
  };

  const providers = isRecord(file["providers"])
    ? mapped(file["providers"], (provider, id) => entry(provider, [id]))
    : file["providers"];

  return Buffer.from(`${JSON.stringify({ ...file, providers }, null, 2)}\n`);
}

// The variables a models.json names.
export function namesIn(content: Buffer): readonly string[] {
  return namesOf(content.toString());
}

function namesOf(text: string): readonly string[] {
  return [...text.replace(/\$[$!]/g, "").matchAll(reference)].map(
    ([, braced, plain]) => braced ?? plain ?? "",
  );
}

function parsed(content: Buffer): Record<string, unknown> {
  const file = modelsIn(content);

  if (file === undefined) {
    throw new InvalidProfile(
      "models.json isn't valid JSON, so keys in it can't be stored safely. Fix it first.",
    );
  }

  return file;
}

// Pi reads models.json with comments.
export function modelsIn(content: Buffer): Record<string, unknown> | undefined {
  try {
    const file: unknown = Bun.JSONC.parse(
      content.toString().replace(/^\uFEFF/, ""),
    );

    return isRecord(file) ? file : undefined;
  } catch {
    return undefined;
  }
}

export function modelsListed(content: Buffer): readonly ModelInfo[] {
  const { providers } = modelsIn(content) ?? {};

  return Object.entries(isRecord(providers) ? providers : {}).flatMap(
    ([provider, value]) => {
      const models = isRecord(value) ? value["models"] : undefined;

      return (Array.isArray(models) ? (models as unknown[]) : []).flatMap(
        (model) => {
          if (!isRecord(model) || typeof model["id"] !== "string") {
            return [];
          }

          const { id, name, contextWindow, reasoning } = model;

          return [
            {
              provider,
              id,
              ...(typeof name === "string" && { name }),
              ...(typeof contextWindow === "number" && { contextWindow }),
              ...(typeof reasoning === "boolean" && { reasoning }),
            },
          ];
        },
      );
    },
  );
}

function mapped(
  record: Readonly<Record<string, unknown>>,
  change: (value: unknown, key: string) => unknown,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, change(value, key)]),
  );
}
