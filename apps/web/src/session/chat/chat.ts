import {
  type ImageAttachment,
  imageTypes,
  type NoticeTag,
  noticeType,
  type UiAction,
} from "@pipoca/protocol";

export type ChatItem = (
  | {
      readonly role: "user";
      readonly text: string;
      readonly images?: readonly ImageAttachment[];
      // Who sent it, in team work several people steer.
      readonly by?: string;
      readonly from?: string;
      readonly quote?: Quoted;
      // The transcript entry, which a fork can start from.
      readonly entryId?: string;
    }
  // What people said to each other in team work (ADR 0065). Pi reads one to
  // the team the next time it's asked, and never one aside.
  | {
      readonly role: "team";
      readonly text: string;
      readonly from: string;
      readonly by: string;
      readonly aside: boolean;
      readonly quote?: Quoted;
    }
  | {
      readonly role: "assistant";
      readonly text: string;
      readonly model?: string;
    }
  | {
      readonly role: "thinking" | "error" | "note";
      readonly text: string;
    }
  | {
      readonly role: "notice";
      readonly text: string;
      readonly notice: NoticeTag;
    }
  | {
      readonly role: "tool";
      readonly id: string;
      readonly name: string;
      readonly args: unknown;
    }
  | {
      readonly role: "result";
      readonly id: string;
      readonly name: string;
      readonly text: string;
      readonly failed: boolean;
      readonly details?: unknown;
    }
) & { readonly at?: string };

interface Part {
  readonly type: string;
  readonly text?: string;
  readonly thinking?: string;
  readonly mimeType?: string;
  readonly data?: string;
  readonly id?: string;
  readonly name?: string;
  readonly arguments?: unknown;
}

interface Entry {
  readonly type: string;
  readonly id?: string;
  readonly timestamp?: string;
  readonly content?: unknown;
  readonly display?: boolean;
  readonly customType?: string;
  readonly details?: unknown;
  readonly message?: {
    readonly role: string;
    readonly content?: string | readonly Part[];
    readonly toolCallId?: string;
    readonly toolName?: string;
    readonly isError?: boolean;
    readonly details?: unknown;
    readonly errorMessage?: string;
    readonly stopReason?: string;
    readonly model?: string;
    readonly command?: string;
    readonly output?: string;
    readonly exitCode?: number | null;
    readonly cancelled?: boolean;
    readonly excludeFromContext?: boolean;
  };
}

// Extensions color the text they post for Pi's TUI: CSI sequences such as
// colors, and OSC sequences such as links.
const terminalCodes =
  // eslint-disable-next-line no-control-regex -- escape codes are what it matches
  /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

export function chatItems(line: string): readonly ChatItem[] {
  let entry: Entry;

  try {
    entry = JSON.parse(line) as Entry;
  } catch {
    return [];
  }

  const at = entry.timestamp;

  return entryItems(entry).map((item) =>
    at === undefined ? item : { ...item, at },
  );
}

function entryItems(entry: Entry): readonly ChatItem[] {
  const message = entry.message;
  const notice = noticeOf(entry);
  if (notice) {
    return [notice];
  }

  if (
    entry.type === "custom_message" &&
    entry.display === true &&
    typeof entry.content === "string"
  ) {
    return [{ role: "note", text: entry.content.replace(terminalCodes, "") }];
  }

  if (entry.type !== "message" || !message) {
    return [];
  }

  const parts =
    typeof message.content === "string"
      ? [{ type: "text", text: message.content }]
      : (message.content ?? []);

  const text = parts
    .flatMap((part) => (part.type === "text" ? (part.text ?? []) : []))
    .join("");

  switch (message.role) {
    case "user": {
      const images = parts.flatMap((part): ImageAttachment[] => {
        const mimeType = imageTypes.find((known) => known === part.mimeType);

        return part.type === "image" &&
          mimeType !== undefined &&
          part.data !== undefined
          ? [{ mimeType, data: part.data }]
          : [];
      });

      return [
        {
          role: "user",
          text,
          ...(images.length > 0 && { images }),
          ...(entry.id !== undefined && { entryId: entry.id }),
        },
      ];
    }

    case "assistant":
      return [
        ...parts.flatMap((part): ChatItem[] => {
          const thought =
            part.type === "thinking" ? (part.thinking ?? "").trim() : "";

          return thought === "" ? [] : [{ role: "thinking", text: thought }];
        }),
        ...(text === ""
          ? []
          : [
              {
                role: "assistant",
                text,
                ...(message.model !== undefined && { model: message.model }),
              } as const,
            ]),
        ...parts.flatMap((part): ChatItem[] =>
          part.type === "toolCall"
            ? [
                {
                  role: "tool",
                  id: part.id ?? "",
                  name: part.name ?? "tool",
                  args: part.arguments,
                },
              ]
            : [],
        ),
        ...(message.errorMessage === undefined
          ? []
          : [
              message.stopReason === "aborted"
                ? ({ role: "note", text: "Stopped" } as const)
                : ({
                    role: "error",
                    text: refusal(message.errorMessage),
                  } as const),
            ]),
      ];
    case "toolResult":
      return [
        {
          role: "result",
          id: message.toolCallId ?? "",
          name: message.toolName ?? "tool",
          text,
          failed: message.isError === true,
          ...(message.details !== undefined && { details: message.details }),
        },
      ];
    // A command the user ran in Pi with "!".
    case "bashExecution": {
      const id = entry.id ?? "";
      const command = message.command ?? "";

      const prefix = message.excludeFromContext === true ? "!!" : "!";

      return [
        { role: "user", text: `${prefix}${command}` },
        { role: "tool", id, name: "bash", args: { command } },
        {
          role: "result",
          id,
          name: "bash",
          text: message.output ?? "",
          failed: message.cancelled === true || (message.exitCode ?? 0) !== 0,
        },
      ];
    }

    default:
      return [];
  }
}

const verbs: Readonly<Record<string, string>> = {
  ask_user: "Asked",
  bash: "Ran",
  edit: "Edited",
  find: "Found",
  grep: "Searched",
  ls: "Listed",
  read: "Read",
  write: "Wrote",
};

const objectKeys = ["path", "command", "pattern", "file_path", "url", "query"];

// A tool call as one line a person can scan: "Read src/app.ts", "Ran bun test".
export function describeTool(
  name: string,
  args: unknown,
): { readonly verb: string; readonly object: string } {
  const fields =
    typeof args === "object" && args !== null
      ? (args as Readonly<Record<string, unknown>>)
      : {};

  const value =
    objectKeys.map((key) => fields[key]).find((v) => typeof v === "string") ??
    Object.values(fields).find((v) => typeof v === "string");

  return {
    verb: verbs[name] ?? name,
    object: typeof value === "string" ? (value.split("\n")[0] ?? "") : "",
  };
}

// A plugin's notice (ADR 0028); one with a tag that doesn't parse stays a note.
function noticeOf(entry: Entry): ChatItem | undefined {
  const { customType, content, details } = entry;
  if (
    entry.type !== "custom_message" ||
    customType !== noticeType ||
    typeof content !== "string" ||
    typeof details !== "object" ||
    details === null
  ) {
    return undefined;
  }

  const { plugin, kind, data, about } = details as Record<string, unknown>;

  return typeof plugin === "string" && typeof kind === "string"
    ? {
        role: "notice",
        text: content,
        notice: {
          plugin,
          kind,
          data,
          ...(typeof about === "string" && { about }),
        },
      }
    : undefined;
}

export interface Step {
  readonly id: string;
  readonly name: string;
  readonly args: unknown;
  readonly result?: {
    readonly text: string;
    readonly failed: boolean;
    readonly details?: unknown;
  };
}

export type Work =
  | { readonly kind: "step"; readonly step: Step }
  | {
      readonly kind: "said" | "thinking" | "error" | "note";
      readonly text: string;
    };

// A turn's parts in the order Pi made them. Tool calls a plugin draws show as
// cards, with what Pi said just before them. Everything else Pi did before
// its answer, what it said between tool calls included, folds into one work
// block, so the answer stays in front.
export type TurnPart =
  | { readonly kind: "said"; readonly text: string }
  | { readonly kind: "card"; readonly step: Step }
  | { readonly kind: "work"; readonly work: readonly Work[] };

// The message a reply answers, with its sender's name.
export interface Quoted {
  readonly by: string;
  readonly text: string;
}

export interface Turn {
  readonly key: number;
  readonly user: string | undefined;
  readonly by?: string;
  readonly from?: string;
  readonly quote?: Quoted;
  readonly team?: Extract<ChatItem, { role: "team" }>;
  // A plugin's notice that started the turn, in place of a user message.
  readonly notice?: { readonly text: string; readonly tag: NoticeTag };
  // Notices about the same thing that came before it, oldest first, which
  // fold under it.
  readonly earlier?: readonly NonNullable<Turn["notice"]>[];
  readonly images?: readonly ImageAttachment[];
  readonly parts: readonly TurnPart[];
  readonly answer: readonly string[];
  readonly started?: string;
  readonly ended?: string;
  readonly model?: string;
}

// What a tool call opened, from its result's details (ADR 0052).
export function openedOf(details: unknown): UiAction | undefined {
  if (typeof details !== "object" || details === null) {
    return undefined;
  }

  const { opened } = details as { opened?: Partial<UiAction> };

  return opened?.kind === "open" &&
    typeof opened.route === "string" &&
    typeof opened.label === "string"
    ? { kind: "open", route: opened.route, label: opened.label }
    : undefined;
}

function addWork(parts: TurnPart[], work: Work): void {
  const last = parts.at(-1);

  if (last?.kind === "work") {
    parts[parts.length - 1] = { kind: "work", work: [...last.work, work] };
  } else {
    parts.push({ kind: "work", work: [work] });
  }
}

// Pi asks the model again after an error, and each failed try is an item of
// its own. Only an error that ended the turn is one; what came before it says
// that Pi tried again.
function foldRetries(items: readonly ChatItem[]): readonly ChatItem[] {
  const ended = items.findLastIndex(
    ({ role }) => role !== "note" && role !== "result",
  );

  return items.flatMap((item, at): readonly ChatItem[] => {
    if (item.role !== "error" || at === ended) {
      return [item];
    }

    const next = items[at + 1];

    return next?.role === "error" && next.text === item.text && at + 1 < ended
      ? []
      : [{ role: "note", text: `${item.text}\nPi tried again.` }];
  });
}

// Groups the items from one user message to the next. Text after the last
// tool call is the answer.
export function turns(
  items: readonly (ChatItem & { readonly key: number })[],
  claimed: (tool: string) => boolean = () => false,
): readonly Turn[] {
  const result: {
    key: number;
    user: string | undefined;
    by: string | undefined;
    from: string | undefined;
    quote: Quoted | undefined;
    team: Turn["team"];
    notice: Turn["notice"];
    images: readonly ImageAttachment[] | undefined;
    started: string | undefined;
    items: ChatItem[];
  }[] = [];

  for (const item of items) {
    const current = result.at(-1);

    const opens =
      item.role === "user" || item.role === "notice" || item.role === "team";

    if (opens || !current) {
      result.push({
        key: item.key,
        user: item.role === "user" ? item.text : undefined,
        by: item.role === "user" ? item.by : undefined,
        from: item.role === "user" ? item.from : undefined,
        quote: item.role === "user" ? item.quote : undefined,
        team: item.role === "team" ? item : undefined,
        notice:
          item.role === "notice"
            ? { text: item.text, tag: item.notice }
            : undefined,
        images: item.role === "user" ? item.images : undefined,
        started: item.at,
        items: opens ? [] : [item],
      });
    } else {
      current.items.push(item);
    }
  }

  return result.map(
    ({
      key,
      user,
      by,
      from,
      quote,
      team,
      notice,
      images,
      started,
      items: all,
    }) => {
      const inTurn = foldRetries(all);

      const lastTool = inTurn.findLastIndex(
        (item) => item.role === "tool" || item.role === "result",
      );

      const results = new Map(
        inTurn.flatMap((item) =>
          item.role === "result"
            ? [
                [
                  item.id,
                  {
                    text: item.text,
                    failed: item.failed,
                    ...(item.details !== undefined && {
                      details: item.details,
                    }),
                  },
                ] as const,
              ]
            : [],
        ),
      );

      const parts: TurnPart[] = [];

      const isCard = (item: ChatItem | undefined): boolean =>
        item?.role === "tool" &&
        (claimed(item.name) ||
          openedOf(results.get(item.id)?.details) !== undefined);

      const work = inTurn.slice(0, lastTool + 1);

      for (const [at, item] of work.entries()) {
        switch (item.role) {
          case "tool": {
            const found = results.get(item.id);

            const step: Step = {
              id: item.id,
              name: item.name,
              args: item.args,
              ...(found && { result: found }),
            };

            if (isCard(item)) {
              parts.push({ kind: "card", step });
            } else {
              addWork(parts, { kind: "step", step });
            }

            break;
          }

          case "assistant":
            if (
              isCard(work.slice(at + 1).find(({ role }) => role === "tool"))
            ) {
              parts.push({ kind: "said", text: item.text });
            } else {
              addWork(parts, { kind: "said", text: item.text });
            }

            break;
          case "thinking":
          case "error":
          case "note":
            addWork(parts, { kind: item.role, text: item.text });
            break;
          case "result":
          case "user":
          case "notice":
          case "team":
            break;
        }
      }

      for (const item of inTurn.slice(lastTool + 1)) {
        if (
          item.role === "thinking" ||
          item.role === "error" ||
          item.role === "note"
        ) {
          addWork(parts, { kind: item.role, text: item.text });
        }
      }

      const tail = inTurn.slice(lastTool + 1);

      const ended = inTurn.findLast(
        (item) => item.role !== "note" && item.at !== undefined,
      )?.at;

      const model = inTurn.findLast(
        (item) => item.role === "assistant" && item.model !== undefined,
      );

      return {
        key,
        user,
        ...(by !== undefined && { by }),
        ...(from !== undefined && { from }),
        ...(quote && { quote }),
        ...(team && { team }),
        ...(notice && { notice }),
        ...(images && { images }),
        ...(started !== undefined && { started }),
        ...(ended !== undefined && { ended }),
        ...(model?.role === "assistant" &&
          model.model !== undefined && { model: model.model }),
        parts,
        answer: tail.flatMap((item) =>
          item.role === "assistant" ? [item.text] : [],
        ),
      };
    },
  );
}

const tallies: readonly {
  readonly tools: readonly string[];
  readonly label: (count: number) => string;
}[] = [
  { tools: ["read"], label: (n) => `read ${counted(n, "file")}` },
  { tools: ["edit", "write"], label: (n) => `edited ${counted(n, "file")}` },
  { tools: ["bash"], label: (n) => `ran ${counted(n, "command")}` },
];

// What a turn's work did, as in "read 6 files · ran 1 command".
export function tally(steps: readonly { readonly name: string }[]): string[] {
  const known = new Set(tallies.flatMap(({ tools }) => tools));
  const others = steps.filter(({ name }) => !known.has(name)).length;

  return [
    ...tallies.flatMap(({ tools, label }) => {
      const count = steps.filter(({ name }) => tools.includes(name)).length;

      return count === 0 ? [] : [label(count)];
    }),
    ...(others === 0 ? [] : [counted(others, "other step")]),
  ];
}

function counted(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}

export function duration(from: string, to: string): string {
  const seconds = Math.max(
    0,
    Math.round((Date.parse(to) - Date.parse(from)) / 1000),
  );

  const minutes = Math.floor(seconds / 60);

  return minutes === 0
    ? `${String(seconds)}s`
    : `${String(minutes)}m ${String(seconds % 60)}s`;
}

// Login notes carry the URLs to open (ADR 0024). A URL doesn't end with the
// sentence's punctuation.
export function linkParts(
  text: string,
): { readonly text: string; readonly link: boolean }[] {
  return text
    .split(/(https?:\/\/\S*[^\s.,;:!?)])/)
    .map((part, at) => ({ text: part, link: at % 2 === 1 }))
    .filter((part) => part.text !== "");
}

// Whether the work holds something to fold: a tool call or Pi's thinking.
export function hasSteps(work: readonly Work[]): boolean {
  return work.some((item) => item.kind === "step" || item.kind === "thinking");
}

export function stepStatus(
  running: boolean,
  failed: boolean,
): "running" | "failed" | "done" {
  if (running) {
    return "running";
  }

  return failed ? "failed" : "done";
}

// Notices nobody answered fold by what they are about: in a run of them,
// each thing keeps one row, at its latest notice, with the ones before it
// (ADR 0084). A notice about nothing in particular stays a row of its own
// without ending the run.
export function foldNotices(all: readonly Turn[]): readonly Turn[] {
  const folded: Turn[] = [];
  let run: { readonly turn: Turn; readonly key: string }[] = [];

  const flush = (): void => {
    const latest = new Map(run.map(({ key }, at) => [key, at]));

    run.forEach(({ turn, key }, at) => {
      if (latest.get(key) !== at) {
        return;
      }

      const earlier = run
        .slice(0, at)
        .filter((each) => each.key === key)
        .flatMap(({ turn: { notice } }) => (notice ? [notice] : []));

      folded.push(earlier.length === 0 ? turn : { ...turn, earlier });
    });

    run = [];
  };

  all.forEach((turn, at) => {
    const tag = unanswered(turn);
    const first = run[0]?.turn.notice?.tag;

    if (
      first !== undefined &&
      (tag?.plugin !== first.plugin || tag.kind !== first.kind)
    ) {
      flush();
    }

    if (tag === undefined) {
      folded.push(turn);
    } else {
      run.push({ turn, key: tag.about ?? `#${String(at)}` });
    }
  });

  flush();

  return folded;
}

// What a model provider said, out of the JSON its answer came in, such as
// 401 {"error":{"message":"invalid key"}}.
function refusal(text: string): string {
  const at = text.indexOf("{");

  if (at === -1) {
    return text;
  }

  try {
    const body = JSON.parse(text.slice(at)) as Record<string, unknown>;
    const inner = body["error"] ?? body;

    const said =
      typeof inner === "object" && "message" in inner ? inner.message : inner;

    return typeof said === "string"
      ? `${text.slice(0, at)}${refusal(said)}`
      : text;
  } catch {
    return text;
  }
}

function unanswered(turn: Turn): NoticeTag | undefined {
  return turn.parts.length === 0 && turn.answer.length === 0
    ? turn.notice?.tag
    : undefined;
}
