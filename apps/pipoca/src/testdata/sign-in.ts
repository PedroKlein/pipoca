import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

// The token in the last setup link a server logged while it had no users.
export function setupTokenOf(logs: readonly string[]): string {
  const token = logs
    .map((line) => /#setup\/([\w-]+)/.exec(line)?.[1])
    .findLast((found) => found !== undefined);

  if (token === undefined) {
    throw new Error("the server logged no setup link");
  }

  return token;
}

export const firstUserLogin = { name: "pedro", password: "correct horse" };

// Creates the first user and returns the Cookie header that signs it in.
export async function firstUserCookie(
  handle: (request: Request) => Promise<Response>,
  server: string | URL,
  token: string,
): Promise<string> {
  const response = await handle(
    new Request(new URL("/api/auth/setup", server).href, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, ...firstUserLogin }),
    }),
  );

  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  if (response.status !== 201 || cookie === undefined) {
    throw new Error(`setup failed: ${String(response.status)}`);
  }

  return cookie;
}

// A cookie an earlier server on the same database gave, under the name it has
// at this server's port.
export function cookieAt(server: URL, cookie: string): string {
  return cookie.replace(/-\d+=/, `-${server.port}=`);
}

// Adds a second user, who isn't an admin, and signs them in.
export async function secondUserCookie(
  server: { readonly url: URL; readonly signedIn: () => Promise<string> },
  database: string,
): Promise<string> {
  await server.signedIn();

  const db = new DatabaseSync(database);

  db.prepare(
    "insert into users (id, name, password_hash, created_at, admin) values (?, 'ana', ?, ?, 0)",
  ).run(randomUUID(), await Bun.password.hash("battery staple"), Date.now());

  db.close();

  const response = await fetch(new URL("/api/auth/session", server.url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "ana", password: "battery staple" }),
  });

  return response.headers.get("set-cookie")?.split(";")[0] ?? "";
}
