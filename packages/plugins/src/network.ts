import type { Owner } from "@pipoca/protocol";
import { HttpError } from "./http";

// How a plugin calls out (ADR 0080). A call to a private host goes through
// an Environment of its owner that reaches it; any other goes straight out.
export interface Network extends NetworkRoutes {
  // Fetches from a host on no private, loopback or link-local address, such
  // as a cluster's own Services, and connects only to the address it checked.
  // It follows no redirect, for the caller to check each. Refusal ends the
  // error for a private address, such as "which an admin allows in ...".
  readonly fetchPublic: (
    url: URL,
    init: RequestInit,
    refusal: string,
  ) => Promise<Response>;
}

export interface NetworkRoutes {
  readonly fetch: (
    url: string | URL,
    init?: RequestInit,
    on?: OnBehalf,
  ) => Promise<Response>;
  // The variables that send a child process's https calls to the URL's host
  // the same way, such as git's. Done ends them.
  readonly env: (url: string, on?: OnBehalf) => Promise<NetworkEnv>;
  // The private host an admin listed at the URL, if it is one.
  readonly privateHost: (
    url: string | URL,
  ) => { readonly teamWatch: boolean } | undefined;
}

// Whose call it is, which picks the Environments it may go through, and
// what it does, in a few words for the relay log, such as "repo search".
export interface OnBehalf {
  readonly owner: Owner;
  readonly action?: string;
}

export interface NetworkEnv {
  readonly env: Readonly<Record<string, string>>;
  readonly done: () => void;
}

// No Environment carries a call to a private host for its owner now.
export class Unreachable extends HttpError {
  constructor(host: string, why: string) {
    super(409, `${host} is a private host and ${why}.`, "unreachable", {
      host,
    });
  }
}
