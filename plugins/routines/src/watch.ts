import { createHash } from "node:crypto";
import type { Network, Owner } from "@pipoca/plugins";
import type { Watch } from "./routine";

const timeoutMs = 30_000;
const maxBytes = 1024 * 1024;
const maxValueLength = 4000;

// What the plugin's schedule keeps for each watch trigger between fetches
// (ADR 0075): what it saw last, by its hash and as the value, and how the
// last fetch went.
export interface Watching {
  readonly owner: Owner;
  readonly name: string;
  readonly trigger: number;
  readonly url: string;
  readonly path?: string;
  readonly seen?: string;
  readonly previous?: unknown;
  readonly checkedAt?: number;
  readonly error?: string;
}

export interface Looked {
  readonly status: number;
  readonly value: unknown;
  readonly seen: string;
}

// Fetches the watch's address and takes the value at its path in the JSON,
// or else the whole text, with a hash to tell whether it changed. A listed
// private host goes through an Environment of the routine's owner (ADR 0080).
export async function look(
  watch: Watch,
  network: Network,
  owner: Owner,
): Promise<Looked> {
  const response = await publicFetch(watch.url, network, owner, {
    headers: { accept: "application/json, text/plain;q=0.9, */*;q=0.5" },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    throw new Error(`${watch.url} answered ${String(response.status)}`);
  }

  const text = await response.text();

  if (text.length > maxBytes) {
    throw new Error(`${watch.url} answered more than 1 MB`);
  }

  let value: unknown = text;

  if (watch.path !== undefined) {
    try {
      value = valueAt(JSON.parse(text), watch.path) ?? null;
    } catch (error) {
      throw new Error(`${watch.url} didn't answer JSON`, { cause: error });
    }
  }

  const json = JSON.stringify(value);

  return {
    status: response.status,
    value:
      typeof value === "string" && value.length > maxValueLength
        ? `${value.slice(0, maxValueLength)}…`
        : value,
    seen: createHash("sha256").update(json).digest("hex"),
  };
}

// Every user can start team routines, so they watch a private host only
// where an admin allowed it (ADR 0080).
export function checkWatch(
  url: string | URL,
  network: Network,
  owner: Owner,
): void {
  const { host } = new URL(url);

  if (owner === "team" && network.privateHost(url)?.teamWatch === false) {
    throw new Error(
      `${host} is private. An admin hasn't allowed team routines to watch it, since every user can start team routines. Ask an admin, or make it a personal routine.`,
    );
  }
}

// A dotted path such as items.0.version, with an optional leading $.
function valueAt(value: unknown, path: string): unknown {
  let found = value;

  for (const part of path.replace(/^\$\.?/, "").split(".")) {
    if (part === "") {
      continue;
    }

    found =
      typeof found === "object" && found !== null && part in found
        ? (found as Record<string, unknown>)[part]
        : undefined;
  }

  return found;
}

// A fetch that keeps away from private, loopback and link-local addresses,
// such as the server's own, on every redirect too, and connects only to the
// address it checked. Only the first address
// may be a private host, and only its own redirects stay on it.
async function publicFetch(
  input: string,
  network: Network,
  owner: Owner,
  init: RequestInit,
): Promise<Response> {
  const first = new URL(input);
  let url = first;

  for (let hop = 0; hop < 5; hop++) {
    if (url.protocol !== "https:") {
      throw new Error(`${url.href} isn't an https address`);
    }

    const listed = network.privateHost(url);

    if (listed !== undefined && hop > 0 && url.host !== first.host) {
      throw new Error(
        `${first.host} redirected to the private host ${url.host}`,
      );
    }

    checkWatch(url, network, owner);

    const response =
      listed === undefined
        ? await network.fetchPublic(url, init, "which a watch doesn't fetch")
        : await network.fetch(
            url,
            { ...init, redirect: "manual" },
            { owner, action: "watching a URL" },
          );

    const location = response.headers.get("location");

    if (response.status < 300 || response.status > 399 || location === null) {
      return response;
    }

    url = new URL(location, url);
  }

  throw new Error(`${url.host} redirected too many times`);
}
