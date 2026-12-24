import { BadRequest, HttpError } from "@pipoca/plugins";
import { addressOf } from "@pipoca/plugins/host";
import type { PluginHost } from "@pipoca/pluginhost";
import { type CloneOptions, RepositoryChanged } from "@pipoca/repositories";
import { gitCredentials } from "@pipoca/workspaces";
import type { Owner } from "@pipoca/protocol";

// A repository the server clones for a person: on a host they have a git
// login for, or on no private address, and then only from the address it
// checked, and with none of the server's own ssh keys or git setup. It signs
// in with the person's git login, or the team's for team work. A URL
// that doesn't parse is left to the clone to refuse.
export async function checkFetchable(
  url: string,
  owner: Owner,
  plugins: Pick<PluginHost, "gitLogins">,
): Promise<CloneOptions> {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return { anonymous: true };
  }

  const logins = plugins.gitLogins(owner, {
    actsAs: null,
    proposes: false,
    workspace: { kind: "clone", repository: url, branch: "" },
  });

  const own = logins.filter(({ host }) => host === parsed.host);

  if (own.length > 0) {
    return { anonymous: true, credentials: gitCredentials(own, process.env) };
  }

  const found = await addressOf(parsed);

  if (found === undefined) {
    throw new BadRequest(`The server couldn't look up ${parsed.hostname}.`);
  }

  if (found.private) {
    throw new BadRequest(
      "The server clones from a private address only on a host you have a git login for.",
    );
  }

  return {
    anonymous: true,
    ...(parsed.protocol === "https:" && {
      resolve: `${parsed.hostname}:${parsed.port || "443"}:${found.address}`,
    }),
  };
}

export function changedSince(error: unknown): never {
  throw error instanceof RepositoryChanged
    ? new HttpError(
        409,
        "The repository changed since you looked. Look at the changes again.",
        "repository_changed",
      )
    : error;
}
