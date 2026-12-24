import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface GitHost {
  readonly port: number;
  readonly stop: () => Promise<void>;
}

// Clones go over https only, so a git server with a throwaway certificate
// stands in for a git host. With a token, it serves only who sends that one.
export async function gitHost(
  folder: () => string,
  token?: string,
): Promise<GitHost> {
  const certs = await mkdtemp(join(tmpdir(), "git-host-certs-"));

  await run("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-subj",
    "/CN=localhost",
    "-days",
    "1",
    "-keyout",
    join(certs, "key.pem"),
    "-out",
    join(certs, "cert.pem"),
  ]);

  process.env["GIT_SSL_NO_VERIFY"] = "true";

  const login = `Basic ${btoa(`x-access-token:${token ?? ""}`)}`;

  const server = Bun.serve({
    port: 0,
    tls: {
      key: Bun.file(join(certs, "key.pem")),
      cert: Bun.file(join(certs, "cert.pem")),
    },
    fetch: async (request) =>
      token === undefined || request.headers.get("authorization") === login
        ? httpBackend(request, folder())
        : new Response("", {
            status: 401,
            headers: { "www-authenticate": 'Basic realm="git"' },
          }),
  });

  return {
    port: server.port ?? 0,
    stop: async () => {
      await server.stop(true);
      await rm(certs, { recursive: true, force: true });
    },
  };
}

async function httpBackend(
  request: Request,
  projects: string,
): Promise<Response> {
  const url = new URL(request.url);

  const backend = spawn("git", ["http-backend"], {
    env: {
      ...process.env,
      GIT_PROJECT_ROOT: projects,
      GIT_HTTP_EXPORT_ALL: "1",
      PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1),
      REQUEST_METHOD: request.method,
      CONTENT_TYPE: request.headers.get("content-type") ?? "",
    },
  });

  backend.stdin.end(Buffer.from(await request.arrayBuffer()));

  const chunks: Buffer[] = [];
  for await (const chunk of backend.stdout) {
    chunks.push(chunk as Buffer);
  }

  const output = Buffer.concat(chunks);
  const end = output.indexOf("\r\n\r\n");
  const headers = new Headers();
  let status = 200;

  for (const line of output.subarray(0, end).toString().split("\r\n")) {
    const [key = "", ...rest] = line.split(":");
    const value = rest.join(":").trim();

    if (key.toLowerCase() === "status") {
      status = Number(value.split(" ")[0]);
    } else {
      headers.set(key, value);
    }
  }

  return new Response(output.subarray(end + 4), { status, headers });
}
