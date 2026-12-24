import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import type { NetworkRoutes } from "./network";

const privateRanges = new BlockList();

for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["240.0.0.0", 4],
] as const) {
  privateRanges.addSubnet(network, prefix, "ipv4");
  // NAT64 writes every IPv4 address, public ones too, as IPv6 (RFC 6052).
  privateRanges.addSubnet(`64:ff9b::${network}`, 96 + prefix, "ipv6");
}

for (const [network, prefix] of [
  ["::", 127],
  ["64:ff9b:1::", 48],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
] as const) {
  privateRanges.addSubnet(network, prefix, "ipv6");
}

export interface HostAddress {
  // As a URL holds it, so an IPv6 address is in brackets.
  readonly address: string;
  // Any of the host's addresses is private, loopback or link-local, such as
  // a cluster's own Services.
  readonly private: boolean;
}

// The address a URL's host has now, or undefined when it has none.
export async function addressOf({
  hostname,
}: URL): Promise<HostAddress | undefined> {
  const bare = hostname.replace(/^\[(.*)\]$/, "$1");

  const addresses =
    isIP(bare) === 0
      ? await lookup(bare, { all: true }).catch(() => [])
      : [{ address: bare, family: isIP(bare) }];

  const [first] = addresses;

  return (
    first && {
      address: first.family === 6 ? `[${first.address}]` : first.address,
      private: addresses.some(({ address, family }) =>
        privateRanges.check(address, family === 6 ? "ipv6" : "ipv4"),
      ),
    }
  );
}

// The network's fetchPublic. A name can answer another address the next time,
// so it connects to the one it checked.
export async function fetchPublic(
  { fetch }: Pick<NetworkRoutes, "fetch">,
  url: URL,
  init: RequestInit,
  refusal: string,
): Promise<Response> {
  const found = await addressOf(url);

  if (found === undefined) {
    throw new Error(`${url.host} has no address`);
  }

  if (found.private) {
    throw new Error(`${url.host} is on a private address, ${refusal}`);
  }

  const pinned = new URL(url);
  pinned.hostname = found.address;

  const headers = new Headers(init.headers);
  headers.set("host", url.host);

  return fetch(pinned, {
    ...init,
    headers,
    redirect: "manual",
    ...(pinned.hostname !== url.hostname && {
      tls: { serverName: url.hostname },
    }),
  });
}
