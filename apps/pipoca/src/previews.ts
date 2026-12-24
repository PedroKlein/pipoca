import { randomBytes, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import type { ServerWebSocket } from "bun";
import type { PreviewRequest, PreviewResponse } from "@pipoca/protocol";
import type { Log, Timer } from "@pipoca/protocol";
import { canSteer } from "@pipoca/people";
import type { Sessions } from "@pipoca/sessions";
import type { Auth } from "./server/http/deps";
import { errorReply, notFound } from "./server/http/replies";
import {
  fromSessionHost,
  type PreviewData,
  type SocketHandler,
  type SocketServer,
} from "./sockets";

interface Target {
  readonly sessionId: string;
  readonly port: number;
}

interface Visit extends Target {
  readonly userId: string;
  // The browser session that opened the preview, which signing out ends.
  readonly browserSession: string;
  readonly expiresAt: number;
}

interface Exchange {
  readonly sessionId: string;
  readonly head: PreviewRequest;
  readonly requestBody: ArrayBuffer;
  readonly answer: (response: Response) => void;
  // Stops waiting for the Session.
  readonly reached: () => void;
  // Stops following whether the person may still open the preview.
  readonly left: () => void;
  host?: ServerWebSocket<PreviewData>;
  response?: ReadableStreamDefaultController<Uint8Array>;
  // A WebSocket's browser end, and its frames until the app's end is open.
  browser?: ServerWebSocket<PreviewData>;
  relaying?: boolean;
  readonly pending?: (string | Buffer)[];
}

const hostTimeoutMs = 10_000;
const grantMs = 60_000;
const visitMs = 12 * 60 * 60_000;
const cookieName = "pipoca-preview";

// Where a preview's origin trades a one-time grant for its cookie. Previewed
// apps don't use a path like this.
const admitPath = "/__pipoca/open";

const previewHost = /^(\d{1,5})--([0-9a-f-]{36})\.(.+)$/;
const openPath = /^\/api\/sessions\/([^/]+)\/previews\/(\d{1,5})$/;
const hostPath = /^\/runner\/sessions\/([^/]+)\/previews\/([\w-]{1,64})$/;

const hopByHop = new Set([
  "connection",
  "content-length",
  "host",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const nullBodyStatuses = new Set([101, 204, 205, 304]);

// Proxies a Session's port at its own origin, <port>--<session>.<host>, so
// the previewed app's scripts never run on Pipoca's origin (ADR 0022). Each
// request travels over a socket the Session host opens for it, as terminals
// do, and Pipoca's cookie never reaches the app (ADR 0037).
export function previewBroker(options: {
  readonly sessions: Sessions;
  readonly auth: Auth;
  // The names Pipoca goes by; a preview's host is one of them with a prefix.
  readonly siteHosts: ReadonlySet<string>;
  readonly secure: boolean;
  readonly timer: Timer;
  readonly log: Log;
}): {
  readonly visit: (
    request: Request,
    server: SocketServer,
  ) => Promise<Response | "upgraded" | undefined>;
  readonly open: (request: Request) => Response | undefined;
  readonly upgrade: (
    request: Request,
    server: SocketServer,
  ) => Response | "upgraded" | undefined;
  readonly websocket: SocketHandler<PreviewData>;
} {
  const { sessions, auth, siteHosts, secure, timer, log } = options;
  const grants = new Map<string, Visit>();
  const visits = new Map<string, Visit>();
  const exchanges = new Map<string, Exchange>();

  const targetOf = (request: Request): Target | undefined => {
    const host = request.headers.get("host") ?? "";
    if (!URL.canParse(`http://${host}`)) {
      return undefined;
    }

    const match = previewHost.exec(new URL(`http://${host}`).hostname);
    const port = Number(match?.[1]);
    if (!match || !siteHosts.has(match[3] ?? "") || port < 1 || port > 65535) {
      return undefined;
    }

    return { sessionId: match[2] ?? "", port };
  };

  const forget = (now: number): void => {
    for (const tokens of [grants, visits]) {
      for (const [token, { expiresAt }] of tokens) {
        if (expiresAt <= now) {
          tokens.delete(token);
        }
      }
    }
  };

  const admit = (url: URL, target: Target): Response => {
    const token = url.searchParams.get("token") ?? "";
    const grant = grants.get(token);
    grants.delete(token);

    if (
      grant === undefined ||
      grant.expiresAt <= Date.now() ||
      !same(grant, target)
    ) {
      return refused();
    }

    const cookie = randomBytes(32).toString("base64url");
    visits.set(cookie, { ...grant, expiresAt: Date.now() + visitMs });

    return new Response(null, {
      status: 302,
      headers: {
        location: samePath(url.searchParams.get("path") ?? "/"),
        "set-cookie": `${cookieName}=${cookie}; HttpOnly; SameSite=Lax; Path=/${secure ? "; Secure" : ""}`,
      },
    });
  };

  const allowed = (visit: Visit): boolean =>
    auth.signIn.userOfSession(visit.browserSession)?.id === visit.userId &&
    canSteer(
      { id: visit.userId, admin: false },
      sessions.owned(visit.sessionId),
    );

  const finish = (connectionId: string): Exchange | undefined => {
    const exchange = exchanges.get(connectionId);
    exchanges.delete(connectionId);
    exchange?.reached();
    exchange?.left();

    return exchange;
  };

  const follow = (connectionId: string, visit: Visit): (() => void) =>
    auth.people.connected(
      visit.userId,
      () => {
        const exchange = finish(connectionId);
        exchange?.answer(refused());
        exchange?.response?.error(new Error("access ended"));
        exchange?.browser?.close(1000, "access ended");
        exchange?.host?.close(1000, "access ended");
      },
      () => allowed(visit),
    );

  const forward = async (request: Request, visit: Visit): Promise<Response> => {
    const { sessionId, port, userId } = visit;
    const connectionId = randomUUID();

    const sent = sessions.send(sessionId, {
      actor: `user:${userId}`,
      type: "preview",
      connectionId,
      port,
    });

    if (!sent.ok) {
      return new Response("This Session isn't running.", { status: 502 });
    }

    const url = new URL(request.url);

    const head: PreviewRequest = {
      method: request.method,
      path: `${url.pathname}${url.search}`,
      headers: requestHeaders(request.headers),
    };

    const body = await request.arrayBuffer();

    if (!allowed(visit)) {
      return refused();
    }

    request.signal.addEventListener("abort", () => {
      finish(connectionId)?.host?.close(1000, "browser went away");
    });

    return new Promise((answer) => {
      exchanges.set(connectionId, {
        sessionId,
        head,
        requestBody: body,
        answer,
        reached: timer.after(hostTimeoutMs, async () => {
          finish(connectionId);
          log("preview not answered", { sessionId, port, connectionId });
          answer(new Response("The Session didn't answer.", { status: 504 }));

          return Promise.resolve();
        }),
        left: follow(connectionId, visit),
      });
    });
  };

  const tunnel = (
    request: Request,
    server: SocketServer,
    visit: Visit,
  ): Response | "upgraded" => {
    const { sessionId, port, userId } = visit;
    const connectionId = randomUUID();

    const sent = sessions.send(sessionId, {
      actor: `user:${userId}`,
      type: "preview",
      connectionId,
      port,
    });

    if (!sent.ok) {
      return new Response("This Session isn't running.", { status: 502 });
    }

    const url = new URL(request.url);

    exchanges.set(connectionId, {
      sessionId,
      head: {
        method: "GET",
        path: `${url.pathname}${url.search}`,
        headers: requestHeaders(request.headers),
        websocket: true,
      },
      requestBody: new ArrayBuffer(0),
      answer: () => undefined,
      pending: [],
      reached: timer.after(hostTimeoutMs, async () => {
        const exchange = finish(connectionId);
        log("preview not answered", { sessionId, port, connectionId });
        exchange?.host?.close(1011, "the Session didn't answer");
        exchange?.browser?.close(1011, "the Session didn't answer");

        return Promise.resolve();
      }),
      left: follow(connectionId, visit),
    });

    // The browser refuses a WebSocket that doesn't agree to one of its
    // protocols, before the app's own answer can arrive.
    const protocol = request.headers
      .get("sec-websocket-protocol")
      ?.split(",")[0]
      ?.trim();

    const upgraded = server.upgrade(request, {
      data: { kind: "preview", role: "browser", connectionId },
      ...(protocol !== undefined && {
        headers: { "sec-websocket-protocol": protocol },
      }),
    });

    if (!upgraded) {
      finish(connectionId);

      return new Response("expected a websocket", { status: 400 });
    }

    return "upgraded";
  };

  return {
    visit: async (request, server) => {
      const target = targetOf(request);
      if (target === undefined) {
        return undefined;
      }

      const url = new URL(request.url);
      if (url.pathname === admitPath) {
        return admit(url, target);
      }

      const cookies = new Bun.CookieMap(request.headers.get("cookie") ?? "");
      const visit = visits.get(cookies.get(cookieName) ?? "");
      if (
        visit === undefined ||
        visit.expiresAt <= Date.now() ||
        !same(visit, target) ||
        !allowed(visit)
      ) {
        return refused();
      }

      if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
        return tunnel(request, server, visit);
      }

      // A previewed app may hold a request open, as server-sent events do.
      server.timeout(request, 0);

      return forward(request, visit);
    },
    open: (request) => {
      const match = openPath.exec(new URL(request.url).pathname);
      if (!match || request.method !== "GET") {
        return undefined;
      }

      const browserSession = auth.signIn.browserSessionOf(request);

      const user =
        browserSession === undefined
          ? undefined
          : auth.signIn.userOfSession(browserSession);

      if (browserSession === undefined || user === undefined) {
        return errorReply(401, "signed_out", "Sign in again.");
      }

      const sessionId = match[1] ?? "";
      const port = Number(match[2]);
      if (
        !canSteer({ id: user.id, admin: false }, sessions.owned(sessionId)) ||
        port < 1 ||
        port > 65535
      ) {
        return notFound();
      }

      const host = (request.headers.get("host") ?? "").replace(
        /^(127\.0\.0\.1|\[::1\])(?=:|$)/,
        "localhost",
      );

      const { hostname } = new URL(`http://${host}`);
      if (isIP(hostname.replace(/^\[|\]$/g, "")) !== 0) {
        return errorReply(
          400,
          "bad_request",
          "previews need Pipoca opened under a name, such as localhost, not an IP address",
        );
      }

      const now = Date.now();
      forget(now);

      const token = randomBytes(32).toString("base64url");

      grants.set(token, {
        sessionId,
        port,
        userId: user.id,
        browserSession,
        expiresAt: now + grantMs,
      });

      const location = new URL(
        `${secure ? "https" : "http"}://${String(port)}--${sessionId}.${host}${admitPath}`,
      );

      location.searchParams.set("token", token);

      location.searchParams.set(
        "path",
        new URL(request.url).searchParams.get("path") ?? "/",
      );

      log("preview opened", { sessionId, port, user: user.id });

      return new Response(null, {
        status: 302,
        headers: { location: location.href },
      });
    },
    upgrade: (request, server) => {
      const match = hostPath.exec(new URL(request.url).pathname);
      if (!match) {
        return undefined;
      }

      const [, sessionId = "", connectionId = ""] = match;
      const exchange = exchanges.get(connectionId);
      if (
        exchange === undefined ||
        exchange.host !== undefined ||
        exchange.sessionId !== sessionId ||
        !fromSessionHost(request, sessions, auth, sessionId)
      ) {
        return notFound();
      }

      return server.upgrade(request, {
        data: { kind: "preview", role: "host", connectionId },
      })
        ? "upgraded"
        : errorReply(400, "bad_request", "expected a websocket");
    },
    websocket: {
      open: (ws) => {
        const exchange = exchanges.get(ws.data.connectionId);
        if (!exchange) {
          ws.close(1000, "preview closed");

          return;
        }

        if (ws.data.role === "browser") {
          exchange.browser = ws;

          return;
        }

        // The app takes as long as it needs, as a dev server's first build may.
        if (exchange.head.websocket !== true) {
          exchange.reached();
        }

        exchange.host = ws;
        ws.send(JSON.stringify(exchange.head));
        ws.send(exchange.requestBody);
      },
      message: (ws, message) => {
        const exchange = exchanges.get(ws.data.connectionId);
        if (exchange === undefined) {
          return;
        }

        if (ws.data.role === "browser") {
          if (exchange.relaying === true) {
            exchange.host?.send(message);
          } else {
            exchange.pending?.push(message);
          }

          return;
        }

        if (exchange.host !== ws) {
          return;
        }

        if (exchange.head.websocket === true) {
          if (exchange.relaying === true) {
            exchange.browser?.send(message);

            return;
          }

          exchange.reached();
          exchange.relaying = true;
          for (const frame of exchange.pending?.splice(0) ?? []) {
            ws.send(frame);
          }

          return;
        }

        if (typeof message !== "string") {
          exchange.response?.enqueue(new Uint8Array(message));

          return;
        }

        const head = JSON.parse(message) as PreviewResponse;
        const headers = new Headers();
        for (const [name, value] of head.headers) {
          if (responseHeader(name.toLowerCase(), value)) {
            headers.append(name, value);
          }
        }

        if (nullBodyStatuses.has(head.status)) {
          exchange.answer(new Response(null, { status: head.status, headers }));

          return;
        }

        const body = new ReadableStream<Uint8Array>({
          start: (controller) => {
            exchange.response = controller;
          },
          cancel: () => {
            finish(ws.data.connectionId);
            ws.close(1000, "browser went away");
          },
        });

        exchange.answer(new Response(body, { status: head.status, headers }));
      },
      close: (ws, code, reason) => {
        const exchange = exchanges.get(ws.data.connectionId);
        if (exchange === undefined) {
          return;
        }

        if (ws.data.role === "browser") {
          finish(ws.data.connectionId);
          exchange.host?.close(1000, "browser went away");

          return;
        }

        if (exchange.host !== ws) {
          return;
        }

        finish(ws.data.connectionId);

        if (exchange.head.websocket === true) {
          exchange.browser?.close(
            code === 1000 ? 1000 : 1011,
            reason || "The preview failed.",
          );

          return;
        }

        if (exchange.response === undefined) {
          exchange.answer(
            new Response(reason || "The preview failed.", { status: 502 }),
          );

          return;
        }

        if (code === 1000) {
          exchange.response.close();
        } else {
          exchange.response.error(new Error(reason));
        }
      },
    },
  };
}

function same(a: Target, b: Target): boolean {
  return a.sessionId === b.sessionId && a.port === b.port;
}

function refused(): Response {
  return new Response("Open this preview from its Session in Pipoca again.", {
    status: 401,
  });
}

// Browsers read a path like /\evil.com as another host.
function samePath(path: string): string {
  const base = "http://preview.invalid";
  const target = new URL(path, base);

  return target.origin === base && path.startsWith("/")
    ? `${target.pathname}${target.search}${target.hash}`
    : "/";
}

// A preview's origin is a subdomain of Pipoca's, so the app may not set a
// cookie for a parent domain or one by Pipoca's names (ADR 0037).
function responseHeader(name: string, value: string): boolean {
  if (hopByHop.has(name)) {
    return false;
  }

  if (name !== "set-cookie") {
    return true;
  }

  const [pair = "", ...attributes] = value.split(";");
  const cookie = (pair.split("=")[0] ?? "").trim().toLowerCase();

  return (
    !cookie.includes("pipoca-session") &&
    !cookie.endsWith("pipoca-preview") &&
    !attributes.some((attribute) =>
      attribute.trim().toLowerCase().startsWith("domain"),
    )
  );
}

// Pipoca's own cookie for the preview stays out of the app's requests.
function requestHeaders(headers: Headers): [string, string][] {
  return [...headers].flatMap(([name, value]): [string, string][] => {
    if (hopByHop.has(name)) {
      return [];
    }

    if (name !== "cookie") {
      return [[name, value]];
    }

    const kept = value
      .split(";")
      .map((cookie) => cookie.trim())
      .filter((cookie) => cookie !== "" && !cookie.startsWith(`${cookieName}=`))
      .join("; ");

    return kept === "" ? [] : [[name, kept]];
  });
}
