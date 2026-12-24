// Where people open Pipoca: --url, or without it the host the request came through. The Host header already
// passed the server's own site check, and HTTPS usually ends in a gateway in
// front of the server (ADR 0034).
export function originOf(request: Request, address?: URL): string {
  if (address !== undefined) {
    return address.origin;
  }

  const url = new URL(request.url);

  const secure =
    url.protocol === "https:" ||
    request.headers.get("x-forwarded-proto") === "https";

  return `${secure ? "https" : "http"}://${request.headers.get("host") ?? url.host}`;
}
