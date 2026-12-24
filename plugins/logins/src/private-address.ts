import type { Network, Owner } from "@pipoca/plugins";

// A fetch that keeps away from private, loopback and link-local addresses,
// such as a cluster's own Services, on every redirect too, unless an admin
// allows the host. It connects only to the address it checked. A host
// listed as private goes through an Environment of the owner (ADR 0080).
export function publicFetch(
  allowed: readonly string[],
  network: Network,
  owner: Owner,
): (input: string | URL, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    let url = new URL(input);

    for (let hop = 0; hop < 5; hop++) {
      const response =
        allowed.includes(url.host) || network.privateHost(url) !== undefined
          ? await network.fetch(
              url,
              { ...init, redirect: "manual" },
              { owner, action: "MCP sign-in" },
            )
          : await network.fetchPublic(
              url,
              init ?? {},
              "which an admin allows in the logins plugin's privateHosts",
            );

      const location = response.headers.get("location");

      if (response.status < 300 || response.status > 399 || location === null) {
        return response;
      }

      url = new URL(location, url);
    }

    throw new Error(`${url.host} redirected too many times`);
  };
}
