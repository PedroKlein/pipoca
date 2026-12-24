import { basename } from "node:path";

// Text in a file that looks like a key someone meant to keep (ADR 0091).
interface FoundKey {
  readonly path: string;
  readonly line: number;
  // Tells one from another without repeating it.
  readonly hash: string;
}

// Keys that say themselves what they are.
const known = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  /\b(?:sk|rk)[-_][\w-]{16,}/g,
  /\bgh[a-z]_\w{20,}/g,
  /\bgithub_pat_\w{20,}/g,
  /\bglpat-[\w-]{16,}/g,
  /\bxox[a-z]-[\w-]{10,}/g,
  /\bhooks\.slack\.com\/services\/[\w/]{16,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bAIza[\w-]{30,}/g,
  /\bya29\.[\w-]{16,}/g,
  /\bnpm_\w{30,}/g,
  /\bhf_\w{20,}/g,
  /\bSG\.[\w-]{16,}/g,
  /\blin_api_\w{16,}/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g,
];

// Names that only ever hold a secret, so whatever they hold counts.
const secretName =
  /passw(?:or)?d|passphrase|secret|token|(?:api|access|private)[-_]?key|credential|authorization|(?:^|_)pat$/i;

const labelled =
  /(?:key|token|secret|passw(?:or)?d|credential|authorization)[\w-]*["'`]?(?:\s*[:=,]\s*|\s+)["'`]?(?:(?:bearer|basic|token)\s+)?([^\s"'`,;)}\]]{12,})/gi;

const assigned = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)=["']?([^\s"']{4,})/g;

const quotedPassword = /passw(?:or)?d["'`]?\s*[:=]\s*["'`]([^"'`]{4,})["'`]/gi;

const inAddress = /\b[a-z][a-z+]*:\/\/[^\s/:@"']*:([^\s/@"']{3,})@/gi;
const inCommand = /\s(?:-u|--user)[ =]["']?[^\s:"']+:([^\s"']{4,})/g;

const scheme = /^(?:bearer|basic|token)\s+/i;

const placeholder =
  /^(?:[$<{%*]|your|xxx|\.\.\.|changeme|example|process\.|env\.|os\.)/i;

export function keysIn(
  files: ReadonlyMap<string, Buffer>,
): readonly FoundKey[] {
  return [...files].flatMap(([path, content]) => {
    const text = content.toString("latin1");
    const found = new Map<string, FoundKey>();

    const add = (key: string, line: number): void => {
      const hash = new Bun.CryptoHasher("sha256").update(key).digest("hex");

      found.set(`${String(line)} ${hash}`, { path, line, hash });
    };

    if (environmentFile(path) && text.trim() !== "") {
      add(text, 1);
    }

    for (const [at, line] of text.split("\n").entries()) {
      for (const key of keysOf(line)) {
        add(key, at + 1);
      }
    }

    if (path.endsWith(".json")) {
      for (const key of keysUnder(jsonIn(text))) {
        const at = text.indexOf(JSON.stringify(key).slice(1, -1));

        add(key, at === -1 ? 1 : text.slice(0, at).split("\n").length);
      }
    }

    return [...found.values()];
  });
}

// Whether text of this length is unlikely to be words, as in x7Kq2.
export function looksRandom(value: string): boolean {
  return (
    value.length >= 12 &&
    value.split(/[^a-z\d]/i).some((part) => /\d[a-z]|[a-z]\d/i.test(part))
  );
}

function environmentFile(path: string): boolean {
  const name = basename(path);

  return name.startsWith(".env") && !/example|sample|template/i.test(name);
}

function keysOf(line: string): readonly string[] {
  const certain = known.flatMap((pattern) =>
    [...line.matchAll(pattern)].map(([key]) => key),
  );

  const held = (pattern: RegExp): readonly string[] =>
    [...line.matchAll(pattern)].map((match) => match.at(-1) ?? "");

  const others = [
    ...held(labelled).filter(looksRandom),
    ...[...line.matchAll(assigned)].flatMap(([, name = "", value = ""]) =>
      secretName.test(name) ? [value] : [],
    ),
    ...held(quotedPassword),
    ...held(inAddress),
    ...held(inCommand),
  ].filter(
    (value) =>
      !placeholder.test(value) &&
      !certain.some((key) => key.includes(value) || value.includes(key)),
  );

  return [...certain, ...others];
}

// What JSON holds under a name for a secret or after a flag for one, on
// whichever line, and in the parts of an address.
function keysUnder(value: unknown, name = ""): readonly string[] {
  if (typeof value === "string") {
    const text = value.replace(scheme, "");

    const suspect =
      (secretName.test(name) && text.length >= 6 && !/\s/.test(text)) ||
      (/^https?:\/\//.test(text) &&
        text
          .replace(/#.*$/, "")
          .split(/[/?&=]/)
          .some((part) => part.length >= 16 && looksRandom(part)));

    return suspect && !placeholder.test(text) ? [text] : [];
  }

  if (Array.isArray(value)) {
    return value.flatMap((each: unknown, at) => {
      const before: unknown = value[at - 1];

      return keysUnder(
        each,
        typeof before === "string" && before.startsWith("-") ? before : name,
      );
    });
  }

  return typeof value === "object" && value !== null
    ? Object.entries(value).flatMap(([key, each]) => keysUnder(each, key))
    : [];
}

function jsonIn(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
