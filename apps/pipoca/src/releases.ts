import {
  errorText,
  type Log,
  type Release,
  type RunsAs,
  type ServerUpdate,
} from "@pipoca/protocol";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { version } from "../package.json";

const published = Type.Array(
  Type.Object({
    tag_name: Type.String(),
    body: Type.Union([Type.String(), Type.Null()]),
    html_url: Type.String(),
    published_at: Type.Union([Type.String(), Type.Null()]),
    draft: Type.Boolean(),
    prerelease: Type.Boolean(),
  }),
);

export interface Releases {
  readonly found: () => Omit<ServerUpdate, "running" | "installs">;
  readonly check: () => Promise<void>;
}

// What is newer than this Pipoca, as its repository on GitHub lists it. The
// request says nothing about the server (ADR 0092).
export function releases({
  url,
  runsAs,
  enabled,
  now,
  changed,
  log,
}: {
  readonly url: string;
  readonly runsAs: RunsAs;
  readonly enabled: () => boolean;
  readonly now: () => number;
  readonly changed: () => void;
  readonly log: Log;
}): Releases {
  let newer: readonly Release[] = [];
  let checkedAt: string | null = null;
  let error: string | null = null;

  return {
    found: () => ({
      version,
      runsAs,
      checks: enabled(),
      checkedAt,
      error,
      newer: enabled() ? [...newer] : [],
      needsSteps: enabled() && newer.some((each) => raisesMinor(each.version)),
    }),
    check: async () => {
      if (!enabled()) {
        return;
      }

      try {
        const response = await fetch(url, {
          headers: { accept: "application/vnd.github+json" },
          signal: AbortSignal.timeout(20_000),
        });

        if (!response.ok) {
          throw new Error(`GitHub answered ${String(response.status)}`);
        }

        newer = newerIn(Value.Parse(published, await response.json()));
        checkedAt = new Date(now()).toISOString();
        error = null;
      } catch (reason) {
        error = errorText(reason);
        log("couldn't look for a new release", { error });
      }

      changed();
    },
  };
}

function newerIn(all: Static<typeof published>): readonly Release[] {
  return all
    .filter(({ draft, prerelease }) => !draft && !prerelease)
    .flatMap(({ tag_name: tag, body, html_url: url, published_at: at }) =>
      /^v\d+\.\d+\.\d+$/.test(tag)
        ? [{ version: tag.slice(1), notes: body ?? "", url, publishedAt: at }]
        : [],
    )
    .filter((each) => Bun.semver.order(each.version, version) > 0)
    .sort((a, b) => Bun.semver.order(b.version, a.version));
}

// Only such a release may ask an admin to do more than update.
function raisesMinor(newest: string): boolean {
  const minorOf = (each: string): string =>
    each.split(".").slice(0, 2).join(".");

  return minorOf(newest) !== minorOf(version);
}
