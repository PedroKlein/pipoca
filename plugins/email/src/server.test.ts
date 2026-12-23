import { afterEach, expect, test } from "bun:test";
import { artifacts } from "@pipoca/artifacts/plugin";
import { server as askServer } from "@pipoca/ask/server";
import {
  definePlugin,
  defineServer,
  type PluginDestinations,
  type Questions,
  type ServerContext,
  type Sessions,
} from "@pipoca/plugins";
import {
  type PluginTest,
  person,
  type TestPluginOptions,
  type TestSession,
  testPlugin,
  until,
} from "@pipoca/testing";
import { SMTPServer } from "smtp-server";
import type { email } from "../plugin";
import { server } from "./server";

interface Message {
  readonly uid: number;
  readonly from: string;
  readonly subject: string;
  readonly messageId: string;
  readonly inReplyTo: string;
  readonly body: string;
  readonly date?: string;
}

const people = [
  { id: "ana", name: "Ana", admin: true },
  { id: "bo", name: "Bo" },
];

const opened: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(opened.splice(0).map(async (close) => close()));
});

const quoted = (text: string): string => JSON.stringify(text);

const address = (mail: string): string => {
  const [mailbox, host] = mail.split("@");

  return `((NIL NIL ${quoted(mailbox ?? "")} ${quoted(host ?? "")}))`;
};

// One message as IMAP's FETCH answers it: a plain-text body of one part,
// which a client downloads as the message's header and text.
function fetched(message: Message, items: string): string {
  const body = Buffer.from(message.body);

  if (/BODY\.PEEK\[HEADER\]/i.test(items)) {
    const header = "Content-Type: text/plain; charset=utf-8\r\n\r\n";

    return `UID ${String(message.uid)} RFC822.SIZE ${String(header.length + body.length)} BODY[HEADER] {${String(header.length)}}\r\n${header} BODY[TEXT]<0> {${String(body.length)}}\r\n${message.body}`;
  }

  const envelope = `(${quoted(message.date ?? "Tue, 3 Nov 2026 08:00:00 +0000")} ${quoted(message.subject)} ${address(message.from)} ${address(message.from)} ${address(message.from)} ${address("support@example.com")} NIL NIL ${message.inReplyTo === "" ? "NIL" : quoted(message.inReplyTo)} ${quoted(message.messageId)})`;

  return `UID ${String(message.uid)} ENVELOPE ${envelope} BODYSTRUCTURE ("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" ${String(body.length)} 1 NIL NIL NIL NIL)`;
}

// A mail server with one mailbox, support@example.com with the password
// "right": just enough IMAP for a client that logs in, opens INBOX and
// fetches by UID, and SMTP that keeps what it is sent.
async function fakeMail() {
  const inbox: Message[] = [
    {
      uid: 1,
      from: "old@example.com",
      subject: "From before",
      messageId: "<old@example.com>",
      inReplyTo: "",
      body: "Old mail.",
    },
  ];

  const sent: string[] = [];
  let checks = 0;
  const outage = { on: false };

  const answer = (line: string): string => {
    const [tag = "*", command = "", ...rest] = line.split(" ");
    const done = `${tag} OK done\r\n`;

    switch (command.toUpperCase()) {
      case "CAPABILITY":
        return `* CAPABILITY IMAP4rev1\r\n${done}`;
      case "LOGIN":
        return rest.join(" ") === '"support@example.com" "right"'
          ? done
          : `${tag} NO [AUTHENTICATIONFAILED] wrong password\r\n`;
      case "SELECT":
      case "EXAMINE":
        checks++;

        return `* ${String(inbox.length)} EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n* OK [UIDNEXT ${String((inbox.at(-1)?.uid ?? 0) + 1)}] ok\r\n${tag} OK [READ-WRITE] done\r\n`;
      case "LOGOUT":
        return `* BYE\r\n${done}`;
      case "UID": {
        const [, range = "", ...items] = rest;
        const [low = "0", high = "*"] = range.split(":");

        const wanted = inbox.filter(
          ({ uid }) =>
            uid >= Number(low) &&
            (high === "*" || uid <= Number(high)) &&
            (range.includes(":") || uid === Number(low)),
        );

        return `${wanted
          .map(
            (message) =>
              `* ${String(inbox.indexOf(message) + 1)} FETCH (${fetched(message, items.join(" "))})\r\n`,
          )
          .join("")}${done}`;
      }

      default:
        return done;
    }
  };

  const imap = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: (socket) => {
        socket.write("* OK fake IMAP ready\r\n");
      },
      data: (socket, data) => {
        for (const line of String(data).split("\r\n")) {
          if (outage.on && / SELECT /i.test(line)) {
            socket.terminate();

            return;
          }

          if (line !== "") {
            socket.write(answer(line));
          }
        }
      },
    },
  });

  const smtp = new SMTPServer({
    disabledCommands: ["STARTTLS"],
    allowInsecureAuth: true,
    onAuth: ({ username, password }, _session, callback) => {
      if (username === "support@example.com" && password === "right") {
        callback(null, { user: username });
      } else {
        callback(new Error("wrong password"));
      }
    },
    onData: (stream, _session, callback) => {
      const chunks: Buffer[] = [];

      stream.on("data", (chunk: Buffer) => chunks.push(chunk));

      stream.on("end", () => {
        sent.push(Buffer.concat(chunks).toString());
        callback();
      });
    },
  });

  const smtpPort = await new Promise<number>((resolve) => {
    smtp.listen(0, "127.0.0.1", () => {
      resolve((smtp.server.address() as { port: number }).port);
    });
  });

  opened.push(async () => {
    imap.stop(true);

    await new Promise<void>((resolve) => {
      smtp.close(resolve);
    });
  });

  return {
    inbox,
    sent,
    outage,
    checks: () => checks,
    servers: {
      imap: { host: "127.0.0.1", port: imap.port, secure: false },
      smtp: { host: "127.0.0.1", port: smtpPort, secure: false },
    },
  };
}

async function started(
  config?: TestPluginOptions<typeof email>["config"],
  o: Pick<TestPluginOptions, "people" | "plugins"> = {},
): Promise<PluginTest> {
  return testPlugin(server, {
    people,
    ...(config !== undefined && { config }),
    ...o,
  });
}

async function addMailbox(
  t: PluginTest,
  mail: Awaited<ReturnType<typeof fakeMail>>,
  password = "right",
): Promise<Response> {
  return t.as("ana").raw("mailboxes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "support",
      address: "support@example.com",
      user: "support@example.com",
      password,
      ...mail.servers,
    }),
  });
}

test("a mailbox is saved only once its logins work, and its new mail is an event", async () => {
  const mail = await fakeMail();
  await using t = await started();

  const refused = await addMailbox(t, mail, "wrong");

  expect(refused.status).toBe(400);
  expect(await refused.text()).toContain("the IMAP server refused");
  expect(await t.as("ana").get("mailboxes")).toEqual([]);

  expect((await addMailbox(t, mail)).status).toBe(201);

  // The first check only learns where the mailbox is.
  expect(mail.checks()).toBe(1);

  mail.inbox.push({
    uid: 2,
    from: "alice@example.com",
    subject: "Can't log in",
    messageId: "<new@example.com>",
    inReplyTo: "",
    body: "It says my password is wrong.",
  });

  await t.clock.advance("60s");

  expect(t.emitted("email.received")).toEqual([
    {
      fields: {
        mailbox: "support",
        from: "alice@example.com",
        fromName: "",
        to: ["support@example.com"],
        subject: "Can't log in",
        date: "2026-11-03T08:00:00.000Z",
        messageId: "<new@example.com>",
        inReplyTo: "",
        text: "It says my password is wrong.",
      },
      to: [person("ana")],
    },
  ]);

  expect(await t.as("ana").get("mailboxes")).toEqual([
    { name: "support", address: "support@example.com", error: null },
  ]);
});

test("a mail server that drops the connection fails that check alone", async () => {
  const mail = await fakeMail();
  await using t = await started();

  await addMailbox(t, mail);

  mail.outage.on = true;
  await t.clock.advance("60s");

  expect(await t.as("ana").get("mailboxes")).toMatchObject([
    { name: "support", error: expect.any(String) as string },
  ]);

  mail.outage.on = false;
  await t.clock.advance("60s");

  expect(await t.as("ana").get("mailboxes")).toMatchObject([{ error: null }]);
});

test("mail with a date that can't be read is still an event", async () => {
  const mail = await fakeMail();
  await using t = await started();

  await addMailbox(t, mail);

  mail.inbox.push({
    uid: 2,
    from: "alice@example.com",
    subject: "Hello",
    messageId: "<undated@example.com>",
    inReplyTo: "",
    body: "Hi.",
    date: "sometime last week",
  });

  await t.clock.advance("60s");

  expect(t.emitted("email.received")).toMatchObject([
    { fields: { subject: "Hello" } },
  ]);
});

test("mailboxes are checked as often as the config says, by hand edits too", async () => {
  process.env["PIPOCA_TEST_MAIL_PASSWORD"] = "right";

  const mail = await fakeMail();

  const config = {
    pollSeconds: 60,
    mailboxes: [
      {
        name: "support",
        address: "support@example.com",
        user: "support@example.com",
        password: { env: "PIPOCA_TEST_MAIL_PASSWORD" },
        ...mail.servers,
      },
    ],
  };

  await using t = await started(config);

  await t.clock.advance("59s");

  expect(mail.checks()).toBe(0);

  await t.clock.advance("1s");
  await until(() => mail.checks() === 1);

  expect(process.env["PIPOCA_TEST_MAIL_PASSWORD"]).toBeUndefined();

  await t.editConfig({ ...config, pollSeconds: 5 });
  await t.clock.advance("60s");
  await until(() => mail.checks() === 2);
  await t.clock.advance("5s");
  await until(() => mail.checks() === 3);
});

test("a reply to mail a Session sent reaches it, even while it is offline", async () => {
  const mail = await fakeMail();
  await using t = await started();

  await addMailbox(t, mail);

  const session = await t.session({ owner: person("ana") });

  const result = await t.tool(
    "email_send",
    {
      to: "alice@example.com",
      subject: "Your login",
      text: "Try resetting your password.",
    },
    { session },
  );

  expect(result.isError).toBe(false);

  const messageId = /Message-ID (<[^>]+>)/.exec(result.text)?.[1] ?? "";

  expect(mail.sent).toHaveLength(1);
  expect(mail.sent[0]).toContain("Subject: Your login");
  expect(mail.sent[0]).toContain(`Message-ID: ${messageId}`);

  await session.online(false);

  mail.inbox.push({
    uid: 2,
    from: "alice@example.com",
    subject: "Re: Your login",
    messageId: "<reply@example.com>",
    inReplyTo: messageId,
    body: "That worked, thanks!",
  });

  await t.clock.advance("60s");
  await until(() => session.queued().length === 1);

  expect(t.emitted("email.received")).toEqual([]);

  await session.online(true);

  const [reply] = await until(
    () => session.delivered(),
    (delivered) => delivered.length === 1,
  );

  expect(reply?.text).toEndWith("\n\nThat worked, thanks!");
  expect(reply?.turn).toBe(true);

  expect(reply?.notice).toMatchObject({
    kind: "email_reply",
    data: { from: "alice@example.com" },
  });
});

test("email_send is offered only to people who may send from a mailbox", async () => {
  const mail = await fakeMail();
  await using t = await started();

  await addMailbox(t, mail);

  const session = await t.session({ owner: person("bo") });

  expect(
    t.tool(
      "email_send",
      { to: "a@example.com", subject: "Hi", text: "Hi" },
      { session },
    ),
  ).rejects.toThrow("email_send isn't offered in this Session");
});

test("email_send sends in team work only from mailboxes the team uses, never a person's", async () => {
  const mail = await fakeMail();
  await using t = await started();

  await addMailbox(t, mail);

  const team = await t.session({ owner: "team", startedBy: "ana" });
  const sending = { to: "a@example.com", subject: "Hi", text: "Hi" };

  expect(t.tool("email_send", sending, { session: team })).rejects.toThrow(
    "email_send isn't offered in this Session",
  );

  const { mailboxes } = (await t.config()) as {
    mailboxes: readonly Record<string, unknown>[];
  };

  await t.editConfig({
    mailboxes: mailboxes.map((mailbox) => ({ ...mailbox, users: ["team"] })),
  });

  expect(await t.tool("email_send", sending, { session: team })).toMatchObject({
    isError: false,
  });
});

test("an invite goes out by mail from a mailbox the inviting admin sends from", async () => {
  const mail = await fakeMail();
  await using t = await started();

  await addMailbox(t, mail);

  t.emit({
    type: "PersonInvited",
    email: "cy@example.com",
    link: "https://pipoca.example.com/#join/abc",
    invitedBy: { id: "ana", name: "Ana" },
    admin: false,
    expiresAt: "2026-11-12T08:00:00.000Z",
  });

  await until(() => mail.sent.length > 0);

  expect(mail.sent[0]).toContain("To: cy@example.com");
  expect(mail.sent[0]).toContain("Subject: Ana invited you to Pipoca");
  expect(mail.sent[0]?.replace(/=\r\n/g, "")).toContain("/#join/abc");
});

let telling: ServerContext<typeof artifacts> | undefined;

const artifactsServer = defineServer(artifacts, (context) => {
  telling = context;
});

test("a mention or review request is mailed to the person's own address, a reply isn't", async () => {
  const mail = await fakeMail();

  await using t = await started(undefined, {
    people: [
      { id: "ana", name: "Ana", admin: true, email: "ana@example.com" },
      { id: "bo", name: "Bo", email: "bo@example.com" },
      { id: "cy", name: "Cy" },
    ],
    plugins: [artifactsServer],
  });

  await addMailbox(t, mail);

  // Activity names email where it can reach them.
  expect(await t.as("ana").get("activity")).toEqual({ reaches: true });
  expect(await t.as("bo").get("activity")).toEqual({ reaches: false });

  const told = (kind: "mention" | "review" | "reply", to: string) => {
    telling?.events.emit(
      "activity",
      {
        kind,
        artifact: "a1",
        headline: `Rui ${kind} on Webhooks`,
        text: "Works for me.",
        url: "/#plugin/artifacts/a1/comments",
      },
      { to: [person(to)] },
    );
  };

  told("reply", "ana");
  told("mention", "bo");
  told("mention", "ana");

  await until(() => mail.sent.length > 0);

  expect(mail.sent).toHaveLength(1);
  expect(mail.sent[0]).toContain("To: ana@example.com");
  // Nothing checks the address is theirs, so the title and names stay in
  // Pipoca too.
  expect(mail.sent[0]).toContain("Subject: You were mentioned in Pipoca");
  expect(mail.sent[0]).not.toContain("Webhooks");

  expect(mail.sent[0]?.replace(/=\r\n/g, "")).toContain(
    "Open it in Pipoca: http",
  );

  expect(mail.sent[0]?.replace(/=\r\n/g, "")).toContain(
    "/#plugin/artifacts/a1/comments",
  );

  // What was written stays in Pipoca.
  expect(mail.sent[0]).not.toContain("Works for me.");

  // A mailbox the team uses reaches everyone with an address.
  const { mailboxes } = (await t.config()) as {
    mailboxes: readonly Record<string, unknown>[];
  };

  await t.editConfig({
    mailboxes: mailboxes.map((mailbox) => ({ ...mailbox, users: ["team"] })),
  });

  expect(await t.as("bo").get("activity")).toEqual({ reaches: true });
  expect(await t.as("cy").get("activity")).toEqual({ reaches: false });

  told("review", "bo");

  await until(() => mail.sent.length > 1);

  expect(mail.sent[1]).toContain("To: bo@example.com");
  expect(mail.sent[1]).toContain("Subject: You were asked to review in Pipoca");
});

// A plugin that starts work from mail, as routines do, so its Sessions'
// questions wait past the turn.
let waits: Questions | undefined;

const starter = defineServer(
  definePlugin({
    id: "starter",
    title: "Starter",
    description: "Starts work whose questions wait.",
  }),
  ({ questions }) => {
    waits = questions;
  },
);

test("a run's question is a reply to the mail its work came from, and only the owner's or an assignee's reply answers it", async () => {
  const mail = await fakeMail();

  // People who sign in by email, as through OIDC, are named by it.
  await using t = await started(undefined, {
    people: [
      { id: "ana", name: "ana@example.com", admin: true },
      { id: "bo", name: "bo@example.com" },
    ],
    plugins: [askServer, starter],
  });

  await addMailbox(t, mail);

  const session = await t.session({ owner: person("ana") });

  waits?.wait(session.id, {
    origin: {
      event: "email.received",
      fields: {
        mailbox: "support",
        from: "alice@example.com",
        subject: "Refund",
        messageId: "<refund@example.com>",
      },
    },
    owner: "ana",
    for: ["bo"],
  });

  expect(
    await asks(session, {
      id: "refund",
      prompt: "Refund the order?",
      type: "single",
      options: [
        {
          value: "approve",
          label: "Approve",
          description: null,
          recommended: false,
        },
        {
          value: "reject",
          label: "Reject",
          description: null,
          recommended: false,
        },
      ],
    }),
  ).toMatchObject({
    wait: "message",
  });

  await until(() => mail.sent.length === 1);

  const [question = ""] = mail.sent;

  expect(question).toContain(
    "To: alice@example.com, ana@example.com, bo@example.com",
  );

  expect(question).toContain("Subject: Re: Refund");
  expect(question).toContain("In-Reply-To: <refund@example.com>");
  expect(question).toContain("Refund the order?");

  const sentId = /Message-ID: (<[^>]+>)/.exec(question)?.[1] ?? "";

  mail.inbox.push({
    uid: 2,
    from: "alice@example.com",
    subject: "Re: Refund",
    messageId: "<alice@example.com>",
    inReplyTo: sentId,
    body: "Approve, please!",
  });

  await t.clock.advance("60s");
  await until(() => t.emitted("email.received").length === 1);

  mail.inbox.push({
    uid: 3,
    from: "bo@example.com",
    subject: "Re: Refund",
    messageId: "<bo@example.com>",
    inReplyTo: sentId,
    body: "Reject.",
  });

  await t.clock.advance("60s");

  const told = await until(
    () => session.delivered(),
    (delivered) => delivered.length === 1,
  );

  expect(told[0]?.text).toEndWith("from bo@example.com:\n\nReject.");
  expect(t.emitted("email.received")).toHaveLength(1);
});

// The Session asks, as the Ask plugin's Session part does for ask_user.
async function asks(
  session: TestSession,
  question: Readonly<Record<string, unknown>>,
): Promise<unknown> {
  const asked = await session.api.raw(
    `/runner/sessions/${session.id}/ext/ask/questions`,
    {
      method: "POST",
      body: JSON.stringify({
        questions: [{ label: "Q1", context: null, ...question }],
        defaults: {},
      }),
    },
  );

  return asked.json();
}

// Delivers routine runs' results, as the routines plugin does.
let delivering: PluginDestinations | undefined;
let seen: Sessions | undefined;

const deliverer = defineServer(
  definePlugin({ id: "deliverer", title: "Deliverer", description: "-" }),
  (context) => {
    delivering = context.destinations;
    seen = context.sessions;
  },
);

test("mails a routine run's result, with the routine's title as its subject unless it names one", async () => {
  const mail = await fakeMail();
  await using t = await started(undefined, { plugins: [deliverer] });

  await addMailbox(t, mail);

  const session = seen?.get((await t.session({ owner: person("ana") })).id);

  if (session === undefined) {
    throw new Error("no Session");
  }

  expect(
    await delivering?.deliver(
      "email.mail",
      { to: "alice@example.com" },
      {
        session,
        routine: "Weekly digest",
        outcome: "done",
        summary: "3 new issues.",
        events: [],
        text: "Weekly digest: Done. 3 new issues.",
      },
    ),
  ).toEqual({ text: "Mailed from support@example.com to alice@example.com" });

  expect(mail.sent[0]).toContain("Subject: Weekly digest");
  expect(mail.sent[0]).toContain("Weekly digest: Done. 3 new issues.");
});
