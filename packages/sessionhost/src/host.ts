import type { Log } from "@pipoca/protocol";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  contentText,
  type ImageContent,
  type UserMessage,
} from "@earendil-works/pi-ai";
import type {
  AgentSession,
  AgentSessionEvent,
  ExtensionError,
} from "@earendil-works/pi-coding-agent";
import type { SessionLogins } from "@pipoca/plugins";
import type { SessionPart } from "@pipoca/plugins/host";
import {
  type Command,
  type ImageAttachment,
  type LiveEvent,
  liveSurface,
  noticeType,
  piTerminal,
  type SlashCommand,
  systemClock,
  systemTimer,
  type ToolSpec,
} from "@pipoca/protocol";
import {
  builtinCommands,
  builtinOf,
  contextUsage,
  runBuiltin,
  settings,
} from "./builtins";
import { workspaceFiles } from "./files";
import { browserHelper, hostPages, type PreviewExchange } from "./pages";
import { webSurfaces } from "./surfaces";
import { setUpPart } from "./parts";
import { remoteUI } from "./ui";
import {
  asksForTrust,
  availableModel,
  type SessionOptions,
  startChild,
  startSession,
  stopSession,
} from "./session";
import { openTerminal, type Terminal, type TerminalOptions } from "./terminal";
import { permissionDetails } from "./details";
import { serverTools } from "./tools";
import { piView } from "./tui";

export interface SessionStream {
  uploadTranscript: (
    start: number,
    lines: readonly string[],
  ) => Promise<number>;
  publish: (events: readonly LiveEvent[]) => Promise<void>;
  // What the listener returns settles once it took the command, which until
  // then is sent again to the Session's next attempt.
  commands: (listener: (command: Command) => Promise<void>) => () => void;
  terminal: (terminalId: string, peer: TerminalPeer) => TerminalChannel;
  preview: (connectionId: string) => PreviewExchange;
  tools: () => Promise<readonly ToolSpec[]>;
  callTool: (id: string, name: string, input: unknown) => Promise<void>;
  // What to ask the person before a call of a tool that asks, if anything.
  toolQuestion: (name: string, input: unknown) => Promise<string | undefined>;
  // Keeps the user's answer for the repository the Session works in.
  answerTrust: (trusted: boolean) => Promise<void>;
  pluginRequest: (
    plugin: string,
    path: string,
    init?: RequestInit,
  ) => Promise<Response>;
}

export interface HostOptions extends SessionOptions {
  readonly parts?: readonly SessionPart[];
  readonly pluginConfig?: Readonly<Record<string, unknown>>;
  readonly firstMessage?: string | null;
  readonly serverToolTimeoutMs?: number;
  // Runs `pipoca open <url>`, for the BROWSER helper.
  readonly opener?: readonly string[];
}

export interface TerminalPeer {
  input: (data: Uint8Array) => void;
  resize: (cols: number, rows: number) => void;
  // The user closed the terminal's tab.
  end: () => void;
  // The socket went away; the shell keeps running.
  closed: () => void;
}

export interface TerminalChannel {
  send: (data: Uint8Array) => void;
  close: () => void;
}

export interface HostedSession {
  readonly stop: () => Promise<void>;
}

const retryMs = 1000;

// Keeps each upload well inside the request timeout and Bun's body limit.
const transcriptBatchChars = 1_000_000;

export type TerminalCommand = Extract<Command, { type: "terminal" }>;

interface Terminals {
  readonly open: (command: TerminalCommand) => void;
  readonly close: () => void;
}

// What a shell printed while nobody watched, replayed to the next socket.
const keptOutputBytes = 64 * 1024;

interface Kept {
  readonly label: string;
  readonly shell: Terminal;
  readonly output: Uint8Array[];
  channel: TerminalChannel | undefined;
}

// Opens session terminals in cwd, with the Environment's variables. A shell outlives its socket until it exits,
// its tab is closed or the Session stops, and a later socket for the same
// terminal picks it up again (ADR 0026).
export function hostTerminals(
  options: Omit<TerminalOptions, "cols" | "rows">,
  stream: Pick<SessionStream, "terminal" | "publish">,
  log: Log,
): Terminals {
  const kept = new Map<string, Kept>();
  let opened = 0;

  const publish = (): void => {
    const terminals = [...kept].map(([id, { label }]) => ({ id, label }));

    stream
      .publish([{ type: "terminals", terminals }])
      .catch((error: unknown) => {
        log("terminal list failed to publish", { error: String(error) });
      });
  };

  const attach = (terminalId: string, terminal: Kept): void => {
    terminal.channel?.close();

    const channel = stream.terminal(terminalId, {
      input: (data) => {
        terminal.shell.write(data);
      },
      resize: (cols, rows) => {
        terminal.shell.resize(cols, rows);
      },
      end: () => {
        terminal.shell.close();
      },
      closed: () => {
        if (terminal.channel === channel) {
          terminal.channel = undefined;
        }
      },
    });

    terminal.channel = channel;
    terminal.output.forEach(channel.send);
  };

  const start = (command: TerminalCommand): Kept => {
    const { terminalId, cols, rows } = command;
    const output: Uint8Array[] = [];
    let size = 0;

    const shell = openTerminal({ ...options, cols, rows }, (data) => {
      output.push(data);
      size += data.byteLength;

      while (size > keptOutputBytes && output.length > 1) {
        size -= output.shift()?.byteLength ?? 0;
      }

      kept.get(terminalId)?.channel?.send(data);
    });

    opened += 1;

    const terminal: Kept = {
      label: `Terminal ${String(opened)}`,
      shell,
      output,
      channel: undefined,
    };

    void shell.exited.then((code) => {
      log("terminal exited", { terminalId, code });
      terminal.channel?.close();
      kept.delete(terminalId);
      publish();
    });

    return terminal;
  };

  return {
    open: (command) => {
      const { terminalId } = command;

      try {
        const existing = kept.get(terminalId);
        const terminal = existing ?? start(command);

        if (existing) {
          existing.shell.resize(command.cols, command.rows);
        } else {
          kept.set(terminalId, terminal);
          publish();
        }

        attach(terminalId, terminal);

        log(existing ? "terminal reattached" : "terminal opened", {
          terminalId,
        });
      } catch (error) {
        log("terminal failed to start", { terminalId, error: String(error) });
        stream.terminal(terminalId, ignoredPeer).close();
      }
    },
    close: () => {
      for (const { shell } of kept.values()) {
        shell.close();
      }
    },
  };
}

const trustIt = "Trust it";
const distrustIt = "Don't trust it";

// The Session starts without the repository's .pi and loads it once the user
// trusts the repository (ADR 0031). Only an explicit answer is kept, so a
// dismissed question, or one a stop cancels, is asked again next time.
async function askForTrust(
  session: AgentSession,
  stream: Pick<SessionStream, "answerTrust">,
  log: Log,
): Promise<void> {
  const answer = await session.extensionRunner
    .getUIContext()
    .select(
      `Trust ${session.sessionManager.getCwd()}? It has its own Pi configuration in .pi, such as extensions, which can run code. Pipoca asks once for each repository.`,
      [trustIt, distrustIt],
    );

  log("repository trust answered", { answer: answer ?? null });

  if (answer === undefined) {
    return;
  }

  if (answer === trustIt) {
    await loadProjectConfig(session);
  }

  await stream.answerTrust(answer === trustIt).catch((error: unknown) => {
    log("repository trust not kept", { error: String(error) });
  });
}

// Pi's own /reload waits for the agent too: reloading mid-turn would drop the
// tools the turn is using.
async function loadProjectConfig(session: AgentSession): Promise<void> {
  if (session.isStreaming || session.isCompacting) {
    await new Promise<void>((resolve) => {
      const unsubscribe = session.subscribe((event) => {
        if (event.type === "agent_settled") {
          unsubscribe();
          resolve();
        }
      });
    });
  }

  session.settingsManager.setProjectTrusted(true);

  const failure = await session.reload().then(
    () =>
      session.resourceLoader
        .getExtensions()
        .errors.map((e) => `${e.path}: ${e.error}`)
        .join("; "),
    (error: unknown) => String(error),
  );

  if (failure !== "") {
    session.settingsManager.setProjectTrusted(false);
    await session.reload();

    throw new Error(
      `the repository's Pi configuration failed to load: ${failure}`,
    );
  }
}

export async function hostSession(
  options: HostOptions,
  stream: SessionStream,
  log: Log,
  startTerminal: (command: TerminalCommand) => void,
): Promise<HostedSession> {
  const live = liveQueue(stream, log);

  const prompts = remoteUI((event) => {
    live.push(event);
  });

  // Extensions draw during startSession, before it returns the session.
  const started: { session?: AgentSession } = {};

  const surfaces = webSurfaces(
    (event) => {
      live.push(event);
    },
    {
      cwd: () => started.session?.sessionManager.getCwd(),
      providers: () =>
        new Set(
          started.session?.modelRuntime
            .getAvailableSnapshot()
            .map(({ provider }) => provider),
        ).size,
      log,
    },
  );

  const ui = { ...prompts.ui, ...surfaces.ui };

  const specs = await stream.tools();

  // A tool the person let run for the rest of the Session asks no more.
  const allowed = new Set<string>();

  const calls = serverTools(
    specs,
    stream.callTool,
    async (name, input, signal) => {
      if (allowed.has(name)) {
        return true;
      }

      const question = await stream.toolQuestion(name, input);

      if (question === undefined) {
        return true;
      }

      const answer = await prompts.permission(
        question,
        permissionDetails(
          input,
          specs.find((spec) => spec.name === name)?.parameters,
        ),
        signal,
        { name, input },
      );

      if (answer === "session") {
        allowed.add(name);
      }

      return answer !== "deny";
    },
    options.serverToolTimeoutMs,
  );

  const parts = await Promise.all(
    (options.parts ?? []).map(async (part) => {
      const name = part.plugin.id;

      return setUpPart(part, {
        publish: (key, data, { waiting, working } = {}) => {
          live.push({
            type: "plugin",
            plugin: name,
            key,
            data,
            ...(waiting === true && { waiting }),
            ...(working === true && { working }),
          });
        },
        askQuestions: prompts.questions,
        askPermission: prompts.permission,
        checkouts: options.checkouts ?? [],
        folder: join(options.sessionDir, "plugins", name),
        log: (message, fields) => {
          log(message, { plugin: name, ...fields });
        },
        startChild: async (child) => {
          if (!started.session) {
            throw new Error("the Session hasn't started yet");
          }

          return startChild(started.session, options, child);
        },
        request: async (path, init) => stream.pluginRequest(name, path, init),
        config: options.pluginConfig?.[name] ?? {},
        clock: systemClock,
        timer: systemTimer,
      });
    }),
  );

  const logins = await modelCredentialsOf(parts, options.parts ?? [])?.();
  const agent = parts.find((part) => part.agent !== undefined)?.agent;

  const pages = hostPages(
    stream.preview,
    (event) => {
      live.push(event);
    },
    log,
  );

  // Pi's tools and extensions read BROWSER from the process.
  const helper =
    options.opener &&
    (await browserHelper(options.sessionDir, options.opener, pages.open));

  Object.assign(process.env, helper?.variables);

  const view = piView(
    options.agentDir,
    stream,
    (event) => {
      live.push(event);
    },
    log,
  );

  const onError = (error: ExtensionError): void => {
    log("extension error", {
      extension: error.extensionPath,
      event: error.event,
      error: error.error,
    });
  };

  // An extension may ask the person something while the Session starts, so
  // answers are taken from here on. What is for Pi waits until it started.
  const held: Held[] = [];
  const pi: { take?: (command: ForPi) => void } = {};

  const outsidePi = (command: Command): command is OutsidePi => {
    if (command.type === "preview") {
      pages.connect(command);
    } else if (command.type === "answer") {
      prompts.answer(command.id, command.value);
    } else if (command.type === "ui_columns") {
      surfaces.resize(command.columns);
    } else if (command.type === "close_page") {
      pages.close(command.id);
    } else if (command.type === "tool_result") {
      calls.result(command.id, command.result);
    } else {
      return false;
    }

    return true;
  };

  const detach = stream.commands(async (command) => {
    if (command.type !== "preview") {
      log("command received", { command: command.type, actor: command.actor });
    }

    if (outsidePi(command)) {
      return;
    }

    if (pi.take !== undefined) {
      pi.take(command);

      return;
    }

    if (command.type === "unqueue") {
      const taken = takeBack(held, command);

      if (taken !== undefined) {
        live.push(editorText(command, taken.images));
      }

      return;
    }

    await new Promise<void>((resolve) => {
      held.push({ command, taken: resolve });
    });
  });

  const session = await startSession(options, {
    ui,
    tools: [...parts.flatMap(({ tools }) => tools), ...calls.tools],
    extensions: [
      { name: "pi-view", factory: view.extension },
      ...parts.flatMap(({ extensions }) => extensions),
    ],
    onError,
    ...(logins && { logins }),
    ...(agent && { agent }),
    openUrl: pages.open,
  }).catch((error: unknown) => {
    detach();

    throw error;
  });

  const tui = view.host(session, {
    uiContext: { ...session.extensionRunner.getUIContext(), ...ui },
    mode: "rpc",
    onError,
  });

  started.session = session;

  const transcript = transcriptSync(session, stream, log);
  const files = filesFeed(session.sessionManager.getCwd(), live, log);

  const pushContext = (): void => {
    const event = contextUsage(session);
    if (event) {
      live.push(event);
    }
  };

  // Pi appends a `!` command's result to the transcript without an event.
  const recordBashResult = session.recordBashResult.bind(session);

  session.recordBashResult = (...args) => {
    recordBashResult(...args);
    transcript.sync();
  };

  const queueFile = join(options.sessionDir, "queue.json");

  const keepQueue = (): void => {
    try {
      saveQueue(session, queueFile);
    } catch (error) {
      log("queued messages not saved", { error: String(error) });
    }
  };

  const unsubscribe = session.subscribe((event) => {
    // Pi announces a queued message before its agent has it, and one it reads
    // before the transcript does, so the file never holds one it has read.
    if (event.type === "queue_update") {
      queueMicrotask(keepQueue);
    } else if (
      event.type === "message_start" &&
      event.message.role === "user"
    ) {
      keepQueue();
    }

    // Before the idle status, which ends a turn for its watchers.
    if (event.type === "agent_settled" || event.type === "compaction_end") {
      pushContext();
    }

    const liveEvent = toLiveEvent(event, session);
    if (liveEvent) {
      live.push(liveEvent);
    }

    if (event.type === "agent_settled") {
      files.refresh();
    }

    if (
      event.type !== "message_update" &&
      event.type !== "tool_execution_update"
    ) {
      transcript.sync();
    }
  });

  // Messages wait for the trust answer, so their turns already have the
  // repository's configuration.
  const trusting = asksForTrust(session.sessionManager.getCwd(), options)
    ? askForTrust(session, stream, log).then(
        () => {
          live.push({ type: "commands", commands: slashCommands(session) });
        },
        (error: unknown) => {
          log("repository trust failed", { error: String(error) });

          live.push({ type: "notify", level: "error", message: String(error) });
        },
      )
    : Promise.resolve();

  // Read before any command arrives, since a message sent while the Session
  // started is waiting and would count as its first.
  const firstMessage = session.sessionManager
    .getEntries()
    .some(({ type }) => type === "message")
    ? null
    : (options.firstMessage ?? null);

  const begun = Promise.withResolvers<undefined>();

  const take = (command: ForPi): void => {
    if (command.type === "explain") {
      prompts.explain(command);

      return;
    }

    if (command.type === "terminal" && command.terminalId === piTerminal) {
      tui.open(command);

      return;
    }

    if (command.type === "terminal") {
      startTerminal(command);

      return;
    }

    if (command.type === "unqueue") {
      const taken = unqueue(session, command);

      if (taken !== undefined && command.sendNow !== true) {
        live.push(editorText(command, attachments(taken)));
      } else if (taken !== undefined && !session.isStreaming) {
        sendQueued(session, taken).catch((error: unknown) => {
          log("command failed", { command: "unqueue", error: String(error) });

          live.push({
            type: "notify",
            level: "error",
            message: `couldn't send it: ${error instanceof Error ? error.message : String(error)}`,
          });
        });
      }

      return;
    }

    const builtin =
      command.type === "message" ? builtinOf(session, command.text) : undefined;

    if (builtin) {
      runBuiltin(session, builtin, {
        prompts,
        push: (event) => {
          live.push(event);
        },
      }).then(
        () => {
          if (builtin.name === "reload") {
            live.push({ type: "commands", commands: slashCommands(session) });
          }
        },
        (error: unknown) => {
          log("command failed", {
            command: builtin.name,
            error: String(error),
          });

          live.push({
            type: "notify",
            level: "error",
            message: `/${builtin.name} failed: ${error instanceof Error ? error.message : String(error)}`,
          });
        },
      );

      return;
    }

    (command.type === "message" ? begun.promise : Promise.resolve())
      .then(async () => run(session, command))
      .then(
        async () => {
          if (command.type === "set_model" || command.type === "set_thinking") {
            live.push(await settings(session));
            pushContext();
          }
        },
        (error: unknown) => {
          log("command failed", {
            command: command.type,
            error: String(error),
          });

          live.push({
            type: "notify",
            level: "error",
            message: `${command.type} failed: ${String(error)}`,
          });
        },
      );
  };

  // As after Stop, they wait for the person to send them or for the next turn.
  try {
    const { steer, followUp } = await savedQueue(queueFile);

    await requeue(session, "steer", steer);
    await requeue(session, "followUp", followUp);
  } catch (error) {
    log("queued messages not restored", { error: String(error) });
  }

  pi.take = take;

  for (const { command, taken } of held.splice(0)) {
    take(command);
    taken();
  }

  live.push({ type: "status", status: "idle" });
  live.push({ type: "commands", commands: slashCommands(session) });
  live.push(await settings(session));
  pushContext();
  files.refresh();
  transcript.sync();

  let stopped = false;

  void trusting.then(async () => {
    // An extension's command may run for as long as it likes.
    if (firstMessage?.startsWith("/") === true) {
      begun.resolve(undefined);
    }

    if (firstMessage !== null && !stopped) {
      await session
        .prompt(firstMessage, {
          streamingBehavior: "followUp",
          preflightResult: () => {
            begun.resolve(undefined);
          },
        })
        .catch((error: unknown) => {
          log("first message failed", { error: String(error) });

          live.push({
            type: "notify",
            level: "error",
            message: `first message failed: ${String(error)}`,
          });
        });
    }

    begun.resolve(undefined);
  });

  return {
    stop: async () => {
      stopped = true;
      detach();
      tui.close();
      surfaces.close();
      files.stop();
      pages.stop();
      helper?.stop();

      prompts.cancelAll();
      calls.cancelAll();
      await stopSession(session);
      unsubscribe();
      transcript.sync();
      await Promise.all([transcript.close(), live.close()]);
    },
  };
}

// Commands that work while the Session still starts.
type OutsidePi = Extract<
  Command,
  {
    type: "preview" | "answer" | "ui_columns" | "close_page" | "tool_result";
  }
>;

type ForPi = Exclude<Command, OutsidePi>;

interface Held {
  readonly command: ForPi;
  readonly taken: () => void;
}

type Unqueue = Extract<Command, { type: "unqueue" }>;

// Takes back a message that waits for the Session to start.
function takeBack(
  held: Held[],
  { text, sendNow }: Unqueue,
): Extract<Command, { type: "message" }> | undefined {
  for (const [at, { command, taken }] of held.entries()) {
    if (
      sendNow !== true &&
      command.type === "message" &&
      command.text === text
    ) {
      held.splice(at, 1);
      taken();

      return command;
    }
  }

  return undefined;
}

function editorText(
  { text, requestId }: Unqueue,
  attached: readonly ImageAttachment[] = [],
): LiveEvent {
  return {
    type: "editor_text",
    text,
    ...(attached.length > 0 && { images: attached }),
    ...(requestId !== undefined && { requestId }),
  };
}

const ignoredPeer: TerminalPeer = {
  input: () => undefined,
  resize: () => undefined,
  end: () => undefined,
  closed: () => undefined,
};

async function run(
  session: AgentSession,
  command: Extract<
    Command,
    {
      type:
        | "message"
        | "abort"
        | "context"
        | "notice"
        | "set_model"
        | "set_thinking";
    }
  >,
): Promise<void> {
  switch (command.type) {
    case "set_model":
      await session.setModel(
        await availableModel(session.modelRuntime, command.model),
      );

      return;
    case "set_thinking":
      session.setThinkingLevel(command.level);

      return;
    case "context":
      await session.sendCustomMessage(
        {
          customType: "pipoca-context",
          content: command.text,
          display: command.hidden !== true,
        },
        { triggerTurn: false },
      );

      return;
    case "notice":
      await session.sendCustomMessage(
        {
          customType: noticeType,
          content: command.text,
          display: true,
          details: command.notice,
        },
        command.turn
          ? { triggerTurn: true, deliverAs: "followUp" }
          : { triggerTurn: false },
      );

      return;
    case "message":
      await session.prompt(command.text, {
        streamingBehavior: command.delivery ?? "steer",
        ...(command.images && { images: images(command.images) }),
      });

      return;
    case "abort":
      await session.abort();

      return;
  }
}

// Removes text from Pi's queue, or moves it to the end of the steering queue
// with sendNow while Pi works, and queues the rest again in order. Returns the
// message, or undefined when Pi has already read it.
function unqueue(
  session: AgentSession,
  { delivery, text, sendNow }: Unqueue,
): AgentMessage | undefined {
  const queued = queuedMessages(session.agent);

  const index = queued[delivery].findIndex(
    (message) =>
      message.role === "user" && contentText(message.content, "") === text,
  );

  if (index === -1) {
    return undefined;
  }

  const [taken] = queued[delivery].splice(index, 1);
  if (taken !== undefined && sendNow === true && session.isStreaming) {
    queued.steer.push(taken);
  }

  session.clearQueue();

  void requeue(session, "steer", queued.steer);
  void requeue(session, "followUp", queued.followUp);

  return taken;
}

// Starts a turn with a message taken out of the queue, which holds it again
// when no turn starts.
async function sendQueued(
  session: AgentSession,
  message: AgentMessage,
): Promise<void> {
  if (message.role !== "user") {
    return;
  }

  const sent = imagesOf(message.content);
  let started = false as boolean;

  try {
    await session.prompt(contentText(message.content, ""), {
      expandPromptTemplates: false,
      streamingBehavior: "steer",
      ...(sent && { images: sent }),
      preflightResult: () => {
        started = true;
      },
    });
  } catch (error) {
    if (!started) {
      await requeue(session, "followUp", [message]);
    }

    throw error;
  }
}

type Delivery = Unqueue["delivery"];

type AgentMessage = AgentSession["messages"][number];

type Queue = Record<Delivery, AgentMessage[]>;

// Written at once, since a runner that goes down gives a Session no time.
function saveQueue(session: AgentSession, file: string): void {
  const { steer, followUp } = queuedMessages(session.agent);

  const queue: Queue = {
    steer: steer.filter(({ role }) => role === "user"),
    followUp: followUp.filter(({ role }) => role === "user"),
  };

  if (queue.steer.length + queue.followUp.length === 0) {
    rmSync(file, { force: true });
  } else {
    writeFileSync(file, JSON.stringify(queue), { mode: 0o600 });
  }
}

async function savedQueue(file: string): Promise<Queue> {
  return existsSync(file)
    ? (JSON.parse(await readFile(file, "utf8")) as Queue)
    : { steer: [], followUp: [] };
}

// Pi's agent shows its queues only through peekQueuedMessages, which returns
// the steering queue, or the follow-up queue when no steering is queued.
function queuedMessages(agent: AgentSession["agent"]): Queue {
  const { steeringMode, followUpMode } = agent;
  agent.steeringMode = "all";
  agent.followUpMode = "all";

  const steeringOrFollowUp = agent.peekQueuedMessages();
  agent.clearSteeringQueue();
  const followUp = agent.peekQueuedMessages();

  const steering =
    steeringOrFollowUp[0] === followUp[0] ? [] : steeringOrFollowUp;

  for (const message of steering) {
    agent.steer(message);
  }

  agent.steeringMode = steeringMode;
  agent.followUpMode = followUpMode;

  return { steer: steering, followUp };
}

// Queues messages one at a time so they keep their order. User messages go
// through Pi's session, which lists them in its queue, and messages from
// extensions go straight to the agent, as Pi queued them.
async function requeue(
  session: AgentSession,
  delivery: Delivery,
  messages: readonly AgentMessage[],
): Promise<void> {
  for (const message of messages) {
    if (message.role === "user") {
      await session[delivery](
        contentText(message.content, ""),
        imagesOf(message.content),
      );
    } else {
      session.agent[delivery](message);
    }
  }
}

function imagesOf(content: UserMessage["content"]): ImageContent[] | undefined {
  const found =
    typeof content === "string"
      ? []
      : content.filter((part) => part.type === "image");

  return found.length > 0 ? found : undefined;
}

function attachments(message: AgentMessage): readonly ImageAttachment[] {
  return message.role === "user"
    ? (imagesOf(message.content) ?? []).map(({ mimeType, data }) => ({
        mimeType: mimeType as ImageAttachment["mimeType"],
        data,
      }))
    : [];
}

function images(attached: readonly ImageAttachment[]): ImageContent[] {
  return attached.map((image) => ({ type: "image", ...image }));
}

// Publishes the workspace's paths when they differ from the last ones sent.
function filesFeed(
  cwd: string,
  live: { push: (event: LiveEvent) => void },
  log: Log,
): { readonly refresh: () => void; readonly stop: () => void } {
  let sent = "";
  let stopped = false;

  return {
    refresh: () => {
      workspaceFiles(cwd).then(
        ({ paths, truncated }) => {
          const key = `${String(truncated)}\0${paths.join("\0")}`;
          if (stopped || key === sent) {
            return;
          }

          sent = key;
          live.push({ type: "files", paths, truncated });
        },
        (error: unknown) => {
          log("listing workspace files failed", { error: String(error) });
        },
      );
    },
    stop: () => {
      stopped = true;
    },
  };
}

// The same list Pi's RPC mode answers get_commands with.
function slashCommands(session: AgentSession): readonly SlashCommand[] {
  const extensions = session.extensionRunner
    .getRegisteredCommands()
    .map(({ invocationName, description }): SlashCommand => ({
      name: invocationName,
      description: description ?? null,
      source: "extension",
    }));

  return [
    ...builtinCommands.filter(
      ({ name }) => !extensions.some((command) => command.name === name),
    ),
    ...extensions,
    ...session.promptTemplates.map(({ name, description }): SlashCommand => ({
      name,
      description,
      source: "prompt",
    })),
    ...session.resourceLoader
      .getSkills()
      .skills.map(({ name, description }): SlashCommand => ({
        name: `skill:${name}`,
        description,
        source: "skill",
      })),
  ];
}

function toLiveEvent(
  event: AgentSessionEvent,
  session: AgentSession,
): LiveEvent | undefined {
  if (event.type === "agent_start") {
    return { type: "status", status: "running" };
  }

  if (event.type === "agent_settled") {
    return {
      type: "status",
      status: "idle",
      transcriptLength: transcriptLength(session),
    };
  }

  if (
    event.type === "message_update" &&
    event.assistantMessageEvent.type === "text_delta"
  ) {
    return { type: "text", delta: event.assistantMessageEvent.delta };
  }

  if (
    event.type === "message_update" &&
    event.assistantMessageEvent.type === "thinking_delta"
  ) {
    return { type: "thinking", delta: event.assistantMessageEvent.delta };
  }

  if (event.type === "queue_update") {
    return {
      type: "queue",
      steering: event.steering,
      followUp: event.followUp,
    };
  }

  if (event.type === "tool_execution_start") {
    return {
      type: "tool_start",
      toolCallId: event.toolCallId,
      toolName: event.toolName,
    };
  }

  if (event.type === "tool_execution_end") {
    return {
      type: "tool_end",
      toolCallId: event.toolCallId,
      isError: event.isError,
    };
  }

  return undefined;
}

// Pi's file holds its header and then one line per entry, and only exists
// once the session has a conversation.
function transcriptLength({
  sessionFile,
  sessionManager,
}: AgentSession): number {
  return sessionFile !== undefined && existsSync(sessionFile)
    ? sessionManager.getEntryCount() + 1
    : 0;
}

function liveQueue(
  stream: SessionStream,
  log: Log,
): { push: (event: LiveEvent) => void; close: () => Promise<void> } {
  let pending: LiveEvent[] = [];
  let sending = Promise.resolve();
  let scheduled = false;
  let closed = false;

  const schedule = (): void => {
    if (!scheduled) {
      scheduled = true;
      sending = sending.then(send);
    }
  };

  const send = async (): Promise<void> => {
    scheduled = false;
    const events = pending;
    pending = [];
    try {
      await stream.publish(events);
    } catch (error) {
      const status = pending.some((event) => event.type === "status")
        ? undefined
        : events.findLast((event) => event.type === "status");

      const retry = [...(status ? [status] : []), ...latestSurfaces(events)];

      log("live events dropped", {
        count: events.length - retry.length,
        error: String(error),
        retryInMs: retry.length > 0 ? retryMs : undefined,
      });

      if (retry.length > 0 && !closed) {
        pending.unshift(...retry);
        await sleep(retryMs);
        schedule();
      }
    }
  };

  return {
    push: (event) => {
      pending.push(event);
      schedule();
    },
    close: async () => {
      closed = true;

      let drained: Promise<void>;
      do {
        drained = sending;
        await drained;
      } while (drained !== sending);
    },
  };
}

// The server keeps only the latest event for each surface, so a failed post
// needs to resend no more than that.
function latestSurfaces(events: readonly LiveEvent[]): LiveEvent[] {
  const latest = new Map<string, LiveEvent>();

  for (const event of events) {
    const surface = liveSurface(event);
    if (surface) {
      latest.delete(surface.key);
      latest.set(surface.key, event);
    }
  }

  return [...latest.values()];
}

function transcriptSync(
  session: AgentSession,
  stream: SessionStream,
  log: Log,
): { sync: () => void; close: () => Promise<void> } {
  let acked: number | undefined;
  let closed = false;
  let running: Promise<void> | undefined;
  let dirty = false;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const upload = async (): Promise<void> => {
    const file = session.sessionFile;
    if (file === undefined) {
      return;
    }

    const text = await readFile(file, "utf8").catch(() => "");
    const lines = text.split("\n").slice(0, -1);

    acked ??= await stream.uploadTranscript(0, []);
    while (acked < lines.length) {
      const start = acked;

      acked = await stream.uploadTranscript(
        start,
        transcriptBatch(lines, start),
      );

      if (acked <= start) {
        break;
      }
    }

    if (acked > lines.length) {
      log("server transcript is longer than the local file", {
        file,
        acked,
        lines: lines.length,
      });
    }
  };

  const loop = async (): Promise<void> => {
    while (dirty) {
      dirty = false;
      try {
        await upload();
      } catch (error) {
        log("transcript upload failed", {
          acked,
          error: String(error),
          retryInMs: retryMs,
        });

        if (closed) {
          return;
        }

        retry ??= setTimeout(() => {
          retry = undefined;
          sync();
        }, retryMs);

        return;
      }
    }
  };

  const sync = (): void => {
    dirty = true;

    running ??= loop().finally(() => {
      running = undefined;
    });
  };

  return {
    sync,
    close: async () => {
      closed = true;
      clearTimeout(retry);
      await running;
    },
  };
}

function transcriptBatch(
  lines: readonly string[],
  start: number,
): readonly string[] {
  let end = start + 1;
  let size = lines[start]?.length ?? 0;
  while (end < lines.length) {
    size += lines[end]?.length ?? 0;
    if (size > transcriptBatchChars) {
      break;
    }

    end++;
  }

  return lines.slice(start, end);
}

// One plugin keeps the Session's model logins, so two that both would is a
// mistake to show instead of a choice to make.
function modelCredentialsOf(
  set: readonly Awaited<ReturnType<typeof setUpPart>>[],
  parts: readonly SessionPart[],
): (() => Promise<SessionLogins>) | undefined {
  const giving = set.flatMap(({ modelCredentials }, index) =>
    modelCredentials === undefined
      ? []
      : [{ plugin: parts[index]?.plugin.id, modelCredentials }],
  );

  if (giving.length > 1) {
    throw new Error(
      `only one plugin keeps model logins, but ${giving.map(({ plugin }) => plugin).join(" and ")} both do`,
    );
  }

  return giving[0]?.modelCredentials;
}
