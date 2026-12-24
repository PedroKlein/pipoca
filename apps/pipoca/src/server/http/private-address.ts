import { BadRequest } from "@pipoca/plugins";
import { addressOf } from "@pipoca/plugins/host";
import type { PluginHost } from "@pipoca/pluginhost";
import type { CloneOptions } from "@pipoca/repositories";

// A repository the server clones for a person: on a host they have a git
// login for, or on no private address, and then only from the address it
// checked, and with none of the server's own ssh keys or git setup. A URL
// that doesn't parse is left to the clone to refuse.
export async function checkFetchable(
  url: string,
  person: string,
  plugins: Pick<PluginHost, "gitLogins">,
): Promise<CloneOptions> {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return { anonymous: true };
  }

  const logins = plugins.gitLogins(`person:${person}`, {
    actsAs: null,
    proposes: false,
    workspace: { kind: "clone", repository: url, branch: "" },
  });

  if (logins.some(({ host }) => host === parsed.host)) {
    return { anonymous: true };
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
