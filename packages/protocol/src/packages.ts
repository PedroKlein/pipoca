// A package source without its version, and the version or git ref it names.
export function packageVersion(source: string): {
  readonly kind: "npm" | "git" | "folder";
  readonly unversioned: string;
  readonly version?: string;
} {
  const trimmed = source.trim();
  const npm = /^(npm:@?[^@]+)(?:@(.+))?$/.exec(trimmed);

  const git =
    /^((?:git:)?(?:https?|ssh|git):\/\/(?:[^@/]+@)?[^@#]+|git:(?:git@)?[^@#]+)(?:[@#](.+))?$/i.exec(
      trimmed,
    );

  if (npm === null && git === null) {
    return { kind: "folder", unversioned: trimmed };
  }

  const [, unversioned = trimmed, version] = npm ?? git ?? [];

  return {
    kind: npm ? "npm" : "git",
    unversioned,
    ...(version !== undefined && { version }),
  };
}

// Whether a source always installs the same package: a full npm version or a
// git commit (ADR 0091). A folder is what it is at the moment.
export function hasExactVersion(source: string): boolean {
  const { kind, version = "" } = packageVersion(source);

  return (
    kind === "folder" ||
    (kind === "npm"
      ? /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/
      : /^[0-9a-f]{7,40}$/
    ).test(version)
  );
}

// Whether nothing can move what a source installs. A branch or tag can look
// like a short commit, such as 20240101.
export function isFixed(source: string): boolean {
  const { kind, version = "" } = packageVersion(source);

  return hasExactVersion(source) && (kind !== "git" || version.length === 40);
}

// Where to read a git package over https, whichever way its source is
// written.
export function packageRepository(source: string): string | undefined {
  const { kind, unversioned } = packageVersion(source);

  if (kind !== "git") {
    return undefined;
  }

  const path = unversioned
    .replace(/^git:(?!\/\/)/, "")
    .replace(/^ssh:\/\/([^/]+?):\d+\//i, "$1/")
    .replace(/^[a-z]+:\/\//i, "")
    .replace(/^[^@/]+@([^:/]+):/, "$1/")
    .replace(/^[^@/]+@/, "")
    .replace(/\/+$/, "");

  return `https://${path}`;
}

// What Pi tells packages apart by, ignoring the version or ref: an npm
// package's name, a git repository's host and path, or a local path as
// written (Pi's docs/packages.md, "Understand scope and identity").
export function packageIdentity(source: string): string {
  const trimmed = source.trim();

  if (trimmed.startsWith("npm:")) {
    const spec = trimmed.slice("npm:".length);
    const at = spec.indexOf("@", spec.startsWith("@") ? 1 : 0);

    return `npm:${at === -1 ? spec : spec.slice(0, at)}`;
  }

  const url = trimmed.startsWith("git:") ? trimmed.slice("git:".length) : "";

  if (url === "" && !/^(https?|ssh|git):\/\//i.test(trimmed)) {
    return trimmed;
  }

  const repo = (url === "" ? trimmed : url)
    .replace(/#.*$/, "")
    .replace(/^[a-z+]+:\/\//i, "")
    .replace(/^[^@/]+@([^:/]+):/, "$1/")
    .replace(/^[^@/]+@/, "")
    .replace(/(\/[^/@]+)@[^/]*$/, "$1")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");

  const [host = "", ...path] = repo.split("/");

  return `git:${host.toLowerCase()}/${path.join("/")}`;
}
