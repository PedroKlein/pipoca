import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import type { PluginHost } from "@pipoca/pluginhost";
import {
  hasExactVersion,
  packageRepository,
  packageVersion,
  type Log,
  type Owner,
} from "@pipoca/protocol";
import { latestCommit } from "@pipoca/repositories";
import { checkFetchable } from "./private-address";

const timeoutMs = 20_000;

interface Found {
  // The same source at the version it installs now.
  readonly exact: string | null;
  // The source at the newest version, when that is a later one.
  readonly newer: string | null;
}

export interface PackageVersions {
  readonly find: (source: string, owner: Owner) => Promise<Found>;
  // A Profile's new content with each package at an exact version, so every
  // Session gets the one that was there when it was added (ADR 0091). One
  // that can't be found now stays as written.
  readonly pinned: (body: unknown, owner: Owner) => Promise<unknown>;
}

export function packageVersions(
  plugins: Pick<PluginHost, "gitLogins">,
  log: Log,
): PackageVersions {
  const commitOf = async (
    source: string,
    ref: string,
    owner: Owner,
  ): Promise<string | undefined> => {
    // GitLab redirects without the .git, which the server doesn't follow.
    const url = (packageRepository(source) ?? "").replace(
      /(?:\.git)?$/,
      ".git",
    );

    return latestCommit(
      `${url}#${encodeURIComponent(ref)}`,
      await checkFetchable(url, owner, plugins),
    );
  };

  // The source at the version, or null with a line in the log when a host
  // can't be reached or knows no such version.
  const at = async (
    source: string,
    version: string,
    owner: Owner,
  ): Promise<string | null> => {
    const { kind, unversioned } = packageVersion(source);

    try {
      const found =
        kind === "npm"
          ? await npmVersion(unversioned.slice("npm:".length), version)
          : await commitOf(source, version, owner);

      return found === undefined ? null : `${unversioned}@${found}`;
    } catch (error) {
      log("package version not found", { source, error: String(error) });

      return null;
    }
  };

  const exact = async (source: string, owner: Owner): Promise<string | null> =>
    hasExactVersion(source)
      ? source
      : at(source, packageVersion(source).version ?? "", owner);

  return {
    find: async (source, owner) => {
      if (packageVersion(source).kind === "folder") {
        return { exact: source, newer: null };
      }

      const [now, newest] = await Promise.all([
        exact(source, owner),
        at(source, "", owner),
      ]);

      return {
        exact: now,
        newer:
          now !== null && newest !== null && isNewer(newest, now)
            ? newest
            : null,
      };
    },
    pinned: async (body, owner) => {
      if (!isRecord(body) || !Array.isArray(body["packages"])) {
        return body;
      }

      const packages = await Promise.all(
        body["packages"].map(async (pkg: unknown) => {
          const source = isRecord(pkg) ? pkg["source"] : pkg;

          if (typeof source !== "string") {
            return pkg;
          }

          const found = (await exact(source, owner)) ?? source;

          return isRecord(pkg) ? { ...pkg, source: found } : found;
        }),
      );

      return { ...body, packages };
    },
  };
}

// npm itself answers, so a private registry works as it does for installs.
async function npmVersion(
  name: string,
  range: string,
): Promise<string | undefined> {
  if (
    !/^(?:@[\w.~-]+\/)?[\w.~][\w.~-]*$/.test(name) ||
    !/^[\w.^~<>=| *+-]*$/.test(range)
  ) {
    return undefined;
  }

  const { stdout } = await promisify(execFile)(
    "npm",
    [
      "view",
      "--json",
      "--fetch-retries=0",
      "--",
      range === "" ? name : `${name}@${range}`,
      "version",
    ],
    { cwd: tmpdir(), timeout: timeoutMs },
  );

  const found: unknown = JSON.parse(stdout);
  const versions = [found].flat().filter((each) => typeof each === "string");

  return versions.sort((a, b) => Bun.semver.order(a, b)).at(-1);
}

function isNewer(source: string, than: string): boolean {
  const [next, current] = [packageVersion(source), packageVersion(than)];

  return next.kind === "npm"
    ? Bun.semver.order(next.version ?? "", current.version ?? "") > 0
    : !(next.version ?? "").startsWith(current.version ?? "");
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
