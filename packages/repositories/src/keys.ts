// Text in a file that looks like a key someone meant to keep (ADR 0091).
export interface FoundKey {
  readonly path: string;
  readonly line: number;
  // Tells one from another without repeating it.
  readonly hash: string;
}

// The start of each key that says itself what it is.
const known = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  /\b(?:sk|rk)[-_][\w-]{16,}/g,
  /\bgh[a-z]_\w{20,}/g,
  /\bgithub_pat_\w{20,}/g,
  /\bglpat-[\w-]{16,}/g,
  /\bxox[a-z]-[\w-]{10,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bAIza[\w-]{30,}/g,
  /\bnpm_\w{30,}/g,
  /\blin_api_\w{16,}/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g,
];

const inAddress = /\b[a-z][a-z+]*:\/\/[^\s/:@"']*:([^\s/@"']{3,})@/gi;

const named =
  /(?:key|token|secret|passw(?:or)?d|credential|authorization)[\w-]*["'`]?(?:\s*[:=,]\s*|\s+)["'`]?(?:(?:bearer|basic|token)\s+)?([\w\-+/=~.]{12,})/gi;

export function keysIn(
  files: ReadonlyMap<string, Buffer>,
): readonly FoundKey[] {
  return [...files].flatMap(([path, content]) =>
    content
      .toString("latin1")
      .split("\n")
      .flatMap((text, at) =>
        [...new Set(keysOf(text))].map((key) => ({
          path,
          line: at + 1,
          hash: new Bun.CryptoHasher("sha256").update(key).digest("hex"),
        })),
      ),
  );
}

function keysOf(line: string): readonly string[] {
  const certain = known.flatMap((pattern) =>
    [...line.matchAll(pattern)].map(([key]) => key),
  );

  const guessed = [...line.matchAll(named)]
    .map(([, value = ""]) => value)
    .filter(
      (value) =>
        value
          .split(/[^a-z\d]/i)
          .some((part) => /\d[a-z]|[a-z]\d/i.test(part)) &&
        !certain.some((key) => key.includes(value) || value.includes(key)),
    );

  const passwords = [...line.matchAll(inAddress)]
    .map(([, value = ""]) => value)
    .filter((value) => !/^\$|^<.*>$/.test(value));

  return [...certain, ...guessed, ...passwords];
}
