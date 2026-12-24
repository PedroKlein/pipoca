import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { InvalidRepository } from "./manifest";

export interface Clone {
  readonly dir: string;
  readonly commit: string;
}

export interface CloneOptions {
  readonly local?: boolean;
  // A curl resolve entry, host:port:address, so git connects only to the
  // address the server checked.
  readonly resolve?: string;
  // Fetches for a person use none of the server's own ssh keys, agent,
  // .netrc or git config, which may reach repositories the person can't.
  readonly anonymous?: boolean;
  // Variables git signs in with, from the person's git logins.
  readonly credentials?: Readonly<Record<string, string>>;
}

// The host answered, and wants a login.
export class LoginNeeded extends InvalidRepository {}

const timeoutMs = 2 * 60_000;

// A list of refs is small, and a person waits for it as they save.
const listingMs = 20_000;
const maxTarballBytes = 100 * 1024 * 1024;
const execFiled = promisify(execFile);

// The server fetches with its own git setup: only remote https and ssh URLs,
// and file URLs where the caller allows local sources, with no stored
// credentials. Every user sees where something came from, so a URL holds
// none either.
export function trusted(url: string, local: boolean): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new InvalidRepository(`${url} isn't a URL`);
  }

  const protocols = local ? ["https:", "ssh:", "file:"] : ["https:", "ssh:"];

  if (!protocols.includes(parsed.protocol) || /\s/.test(url)) {
    throw new InvalidRepository(
      local
        ? "url must be an https, ssh or file URL"
        : "url must be an https:// or ssh:// git URL",
    );
  }

  if (
    parsed.password !== "" ||
    (parsed.username !== "" && parsed.protocol !== "ssh:")
  ) {
    throw new InvalidRepository(
      "a URL can't hold credentials; use an ssh URL with a key for a private repository",
    );
  }

  return parsed;
}

// A shallow copy of the repository at the ref after #, or its default
// branch, removed after use.
export async function withClone<T>(
  url: string,
  work: (clone: Clone) => Promise<T> | T,
  options: CloneOptions = {},
): Promise<T> {
  const parsed = trusted(url, options.local === true);
  const dir = await mkdtemp(join(tmpdir(), "pipoca-repository-"));

  try {
    const commit = await fetchGit(parsed, dir, options).catch(
      (error: unknown) => {
        throw new InvalidRepository(`could not clone ${url}: ${String(error)}`);
      },
    );

    return await work({ dir, commit });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Fills the folder `into` with a repository's files, without its history,
// or with a .tgz's one folder. The exact version fetched: a git commit, or
// the tarball's SHA-256.
export async function fetchSnapshot(
  url: string,
  into: string,
  options: CloneOptions = {},
): Promise<string> {
  const parsed = trusted(url, true);

  let pinned: string;

  if (isTarball(parsed)) {
    pinned = await fromTarball(parsed, into);
  } else {
    await mkdir(into);
    pinned = await fetchGit(parsed, into, options);
    await rm(join(into, ".git"), { recursive: true, force: true });
  }

  await refuseLinks(into);

  return pinned;
}

// The commit a git URL's ref points at now. Undefined for a tarball, or for
// a ref the repository doesn't list, such as a commit.
export async function latestCommit(
  url: string,
  options: CloneOptions = {},
): Promise<string | undefined> {
  const parsed = trusted(url, true);

  if (isTarball(parsed)) {
    return undefined;
  }

  const { repository, ref } = refOf(parsed);

  const listed = (
    await asked(options, async (settings, env, dir) =>
      git(
        [...settings, "ls-remote", "--", repository, ref, `${ref}^{}`],
        dir,
        env,
        listingMs,
      ),
    )
  )
    .split("\n")
    .flatMap((line) => {
      const [commit, name] = line.split("\t");

      return commit !== undefined && name !== undefined
        ? [{ commit, name }]
        : [];
    });

  // git lists every ref that ends in the name, so a branch old/main too. An
  // annotated tag's own line names the tag object; ^{} is its commit.
  return [
    `refs/tags/${ref}^{}`,
    `refs/tags/${ref}`,
    `refs/heads/${ref}`,
    `${ref}^{}`,
    ref,
  ]
    .map((name) => listed.find((each) => each.name === name)?.commit)
    .find((commit) => commit !== undefined);
}

function isTarball(url: URL): boolean {
  return /\.(tgz|tar\.gz)$/.test(url.pathname);
}

export function refOf(url: URL): {
  readonly repository: string;
  readonly ref: string;
} {
  const repository = new URL(url);
  repository.hash = "";

  return {
    repository: repository.href,
    ref: decodeURIComponent(url.hash.slice(1)) || "HEAD",
  };
}

async function fetchGit(
  url: URL,
  into: string,
  options: CloneOptions = {},
): Promise<string> {
  const { repository, ref } = refOf(url);

  return asked(options, async (settings, env) => {
    await git(["init", "-q"], into, env);

    await git(
      [...settings, "fetch", "-q", "--depth", "1", "--", repository, ref],
      into,
      env,
    );

    await git(["checkout", "-q", "FETCH_HEAD"], into, env);

    return (await git(["rev-parse", "HEAD"], into, env)).trim();
  });
}

// Runs git the way the options ask, with the settings and environment to
// give it, and an empty folder of its own, since git reads a .git where it
// runs. An empty helper keeps out the machine's own logins.
export async function asked<T>(
  { resolve, anonymous = false, credentials }: CloneOptions,
  work: (
    settings: readonly string[],
    env: NodeJS.ProcessEnv,
    dir: string,
  ) => Promise<T>,
): Promise<T> {
  const settings = [
    ...(credentials === undefined ? ["-c", "credential.helper="] : []),
    ...(resolve === undefined ? [] : ["-c", `http.curloptResolve=${resolve}`]),
  ];

  const dir = await mkdtemp(join(tmpdir(), "pipoca-git-"));
  const isolated = anonymous || credentials !== undefined;

  try {
    return await work(
      settings,
      { ...environment(isolated ? dir : undefined), ...credentials },
      dir,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// A link could point the server's own writes and reads at any file it can
// reach.
export async function refuseLinks(folder: string): Promise<void> {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  });

  const link = entries.find((entry) => entry.isSymbolicLink());

  if (link !== undefined) {
    throw new InvalidRepository(
      `it holds a link, ${relative(folder, join(link.parentPath, link.name))}, which something fetched from a URL can't`,
    );
  }
}

// A tarball holds one folder, as npm pack and GitHub's archives make them.
async function fromTarball(url: URL, into: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });

  if (!response.ok) {
    throw new InvalidRepository(
      `fetching ${url.href} answered ${String(response.status)}`,
    );
  }

  const bytes = await capped(response);
  const archive = `${into}.tgz`;
  const unpacked = `${into}.unpacked`;

  try {
    await writeFile(archive, bytes);
    await mkdir(unpacked);

    // GNU and BSD tar both refuse members that climb out with .. or through
    // a link the archive made.
    await run(
      "tar",
      [
        "-xzf",
        archive,
        "--no-same-owner",
        "--no-same-permissions",
        "-C",
        unpacked,
      ],
      unpacked,
    );

    const entries = await readdir(unpacked, { withFileTypes: true });
    const [top] = entries;

    if (entries.length !== 1 || top?.isDirectory() !== true) {
      throw new InvalidRepository("a tarball must hold one folder");
    }

    await rename(join(unpacked, top.name), into);
  } finally {
    await rm(archive, { force: true });
    await rm(unpacked, { recursive: true, force: true });
  }

  return `sha256:${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`;
}

async function capped(response: Response): Promise<Uint8Array> {
  const tooBig = new InvalidRepository(
    `a tarball can be at most ${String(maxTarballBytes / 1024 / 1024)} MB`,
  );

  if (Number(response.headers.get("content-length")) > maxTarballBytes) {
    throw tooBig;
  }

  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();

  for (;;) {
    const read = await reader?.read();

    if (read === undefined || read.done) {
      break;
    }

    const chunk = read.value as Uint8Array;
    size += chunk.byteLength;

    if (size > maxTarballBytes) {
      await reader?.cancel();
      throw tooBig;
    }

    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

export async function git(
  args: readonly string[],
  cwd: string,
  env = environment(),
  timeout = timeoutMs,
): Promise<string> {
  return run(
    "git",
    [
      "-c",
      "protocol.allow=never",
      "-c",
      "protocol.https.allow=always",
      "-c",
      "protocol.ssh.allow=always",
      "-c",
      "protocol.file.allow=always",
      "-c",
      "http.followRedirects=false",
      ...args,
    ],
    cwd,
    `git ${args[0] ?? ""}`,
    env,
    timeout,
  );
}

// Nobody is there to answer a password or host key prompt. With a home, git
// and ssh read nothing of the server's own setup.
function environment(home?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: "C",
    GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: "ssh -o BatchMode=yes",
  };

  if (home === undefined) {
    return env;
  }

  delete env["SSH_AUTH_SOCK"];
  delete env["GIT_ASKPASS"];
  delete env["SSH_ASKPASS"];

  return {
    ...env,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_SSH_COMMAND:
      "ssh -F /dev/null -o BatchMode=yes -o IdentitiesOnly=yes -o IdentityFile=none -o IdentityAgent=none",
  };
}

async function run(
  command: string,
  args: readonly string[],
  cwd: string,
  label = command,
  env = environment(),
  timeout = timeoutMs,
): Promise<string> {
  try {
    const { stdout } = await execFiled(command, args, {
      cwd,
      timeout,
      maxBuffer: 16 * 1024 * 1024,
      env,
    });

    return stdout;
  } catch (error) {
    const message = failure(command, label, error, timeout);

    throw loginRefused(error)
      ? new LoginNeeded(message)
      : new InvalidRepository(message);
  }
}

function loginRefused(error: unknown): boolean {
  const { stderr } = error as { stderr?: unknown };

  return (
    typeof stderr === "string" &&
    /could not read username|authentication failed|returned error: 40[134]|repository .*not found/i.test(
      stderr,
    )
  );
}

function failure(
  command: string,
  label: string,
  error: unknown,
  timeout: number,
): string {
  const { code, killed } = error as {
    code?: unknown;
    killed?: boolean;
  };

  if (code === "ENOENT") {
    return `${command} isn't installed on this server`;
  }

  if (killed === true) {
    return `${label} took longer than ${String(timeout / 1000)} seconds`;
  }

  // What git said can describe hosts the person can't reach themselves.
  return `${label} failed. Check that the URL is right and that the server may read the repository.`;
}
