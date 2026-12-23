import {
  type Environment,
  type ImageAttachment,
  imageLimits,
  type ModelInfo,
  type Quote,
  teamTalkSince,
} from "@pipoca/protocol";
import {
  type Attachment,
  AttachedCard,
  type MountedSession,
} from "@pipoca/plugins/web";
import { Button, Icon, isComposing, sendsOnEnter } from "@pipoca/ui";
import {
  type ReactElement,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { command } from "../../data/client";
import { PluginBoundary } from "../../plugin-boundary";
import { fillsOf, useSessionPlugins } from "../../plugins";
import { usePrimaryId } from "../../primary";
import type { Feed } from "../feed";
import { PromptCard, type PromptHandlers } from "../questions/prompt-card";
import {
  Styled,
  TerminalColumns,
  TerminalText,
} from "../terminal/terminal-text";
import { AttachedImages } from "./attached-images";
import { usePrefill } from "./prefill";
import { Queued } from "./queued";
import { useSend } from "./send";
import { useSuggestions } from "./suggestions";
import { placeholders, type Target } from "./target";
import { TeamTalk } from "./team-talk";
import { SendButtons, Toolbar } from "./toolbar";
import { useDraft } from "./draft";
import { PluginParts, Widgets } from "./widgets";

// A reply in team work, and the name of whoever it answers.
export interface Replying {
  readonly quote: Quote;
  readonly by: string;
}

export function Composer({
  sessionId,
  session,
  feed,
  models,
  hiddenModels,
  unavailableModels,
  hidden,
  report,
  onSend,
  team = false,
  talk = false,
  replying,
  onReplied,
  onFork,
}: {
  readonly sessionId: string;
  readonly session: MountedSession;
  readonly feed: Feed;
  readonly models: readonly ModelInfo[];
  readonly hiddenModels: readonly string[];
  readonly unavailableModels: Environment["unavailableModels"];
  readonly hidden: boolean;
  readonly report: (error: unknown) => void;
  readonly onSend: () => void;
  readonly team?: boolean;
  // Team work others see also talks to people (ADR 0065).
  readonly talk?: boolean;
  readonly replying?: Replying | undefined;
  readonly onReplied?: () => void;
  // Starts a fork whose composer holds what was typed here.
  readonly onFork?: (draft: string) => void;
}): ReactElement {
  const [target, setTarget] = useState<Target>("pi");
  const text = useRef<HTMLTextAreaElement>(null);
  const promptId = usePrimaryId("prompt");
  const generatedId = useId();
  const textId = usePrimaryId("prompt-text") ?? generatedId;
  const modelMenu = useRef<HTMLButtonElement>(null);
  const suggestions = useSuggestions(feed, talk);
  const running = feed.session?.status === "running";
  const { steering, followUp } = feed.queue;
  const [columns, setColumns] = useState<number>();
  const generation = feed.session?.generation;
  const hosted = feed.session?.status === "idle" || running;

  const toPi = !talk || target === "pi";
  const asleep = feed.session?.status === "sleeping" && toPi;

  // What is sent before Pi is up waits for it, in order.
  const starting =
    (feed.session?.status === "queued" ||
      feed.session?.status === "starting") &&
    toPi;

  let placeholder: string = placeholders[talk ? target : "pi"];

  if (asleep) {
    placeholder = "Pi is asleep. Your message wakes it.";
  } else if (starting) {
    placeholder = "Pi is starting. Your messages wait for it.";
  }

  useEffect(() => {
    if (columns === undefined || !hosted) {
      return;
    }

    const later = setTimeout(() => {
      // Only a running Session can hear it, and each start is told again.
      command(sessionId, { type: "ui_columns", columns }).catch(
        () => undefined,
      );
    }, 200);

    return () => {
      clearTimeout(later);
    };
  }, [sessionId, columns, generation, hosted]);

  const [attachments, setAttachments] = useState<readonly Attachment[]>([]);

  const add = useCallback((added: readonly Attachment[]): void => {
    setAttachments((now) => [
      ...now.filter(({ key }) => !added.some((each) => each.key === key)),
      ...added,
    ]);
  }, []);

  useDraft(sessionId, text, hidden);

  const plugins = useSessionPlugins(team);
  const fileParts = fillsOf("session.files", plugins);
  const sessionPlugins = feed.session ? plugins : [];
  const attachParts = fillsOf("session.attach", sessionPlugins);
  const meterParts = fillsOf("session.meter", sessionPlugins);
  const [uploading, setUploading] = useState(false);

  const { images, setImages, files, setFiles, attach, send } = useSend({
    attachments,
    setAttachments,
    sessionId,
    keepsFiles: fileParts.length > 0,
    uploading,
    feed,
    talk,
    target,
    replying,
    onReplied,
    report,
    onSend,
    textRef: text,
    modelMenuRef: modelMenu,
  });

  const addImages = useCallback(
    (added: readonly ImageAttachment[]): void => {
      setImages((current) =>
        [
          ...added.map((image) => ({
            ...image,
            id: crypto.randomUUID(),
            name: "image",
          })),
          ...current,
        ].slice(0, imageLimits.count),
      );
    },
    [setImages],
  );

  usePrefill(sessionId, text, feed.editorText, add, addImages);

  const handlers: PromptHandlers = {
    answer: (id, value) => {
      command(sessionId, { type: "answer", id, value }).catch(report);
    },
    explain: (id, questionId, value, question) => {
      command(sessionId, {
        type: "explain",
        id,
        questionId,
        value,
        question,
      }).catch(report);
    },
  };

  return (
    <div className="mx-auto flex w-full max-w-chat flex-col gap-2 px-4 pb-4">
      {feed.prompts.map((open) => (
        <PromptCard
          key={open.prompt.id}
          open={open}
          handlers={handlers}
          session={session}
        />
      ))}

      <Queued
        sessionId={sessionId}
        unsent={feed.session?.unsent ?? []}
        steering={steering}
        followUp={followUp}
        running={running}
        report={report}
      />

      <TerminalColumns onColumns={setColumns} />

      {feed.session && <PluginParts session={session} team={team} />}

      <Widgets widgets={feed.widgetsAbove} />

      {!hidden && (
        <form
          id={promptId}
          onSubmit={(event) => {
            event.preventDefault();
            send("followUp");
          }}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes("Files")) {
              event.preventDefault();
            }
          }}
          onDrop={(event) => {
            if (event.dataTransfer.files.length > 0) {
              event.preventDefault();
              attach([...event.dataTransfer.files]);
            }
          }}
          className="flex flex-col gap-1.5"
        >
          <div className="relative flex flex-col gap-2 rounded-xl border border-line bg-elevated py-2 pr-2 pl-4 shadow-card transition-[border-color,box-shadow] duration-150 focus-within:border-line-focus focus-within:ring-4 focus-within:ring-focus">
            {suggestions.menu}
            <label htmlFor={textId} className="sr-only">
              {placeholders[talk ? target : "pi"]}
            </label>
            {replying && (
              <p className="flex items-start gap-2 border-l-2 border-line-strong pl-2 text-label text-fg-dim">
                <span className="min-w-0 flex-1">
                  Replying to <span className="font-medium">{replying.by}</span>
                  <span className="line-clamp-1">{replying.quote.text}</span>
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  iconOnly
                  aria-label="Cancel the reply"
                  onClick={onReplied}
                >
                  <Icon name="x" className="size-3.5" />
                </Button>
              </p>
            )}
            {talk && target === "pi" && (
              <TeamTalk
                unread={teamTalkSince(feed.voices).length}
                onFork={
                  onFork &&
                  (() => {
                    const draft = text.current?.value ?? "";

                    if (text.current) {
                      text.current.value = "";
                    }

                    onFork(draft);
                  })
                }
              />
            )}
            <div className="flex flex-wrap gap-2 pt-1 empty:hidden">
              <AttachedImages
                images={images}
                onRemove={(id) => {
                  setImages((current) =>
                    current.filter((each) => each.id !== id),
                  );
                }}
              />
              {fileParts.map(({ plugin, Component }) => (
                <PluginBoundary key={plugin} name={plugin}>
                  <Component
                    session={session}
                    files={files}
                    onRemove={(file) => {
                      setFiles((current) =>
                        current.filter((each) => each !== file),
                      );
                    }}
                    onUploading={setUploading}
                  />
                </PluginBoundary>
              ))}
              {attachments.length > 0 && (
                <ul aria-label="Attached" className="flex flex-wrap gap-2">
                  {attachments.map((each) => (
                    <li key={each.key} className="min-w-0">
                      <AttachedCard
                        icon={each.icon}
                        title={each.title}
                        detail={each.detail}
                        onRemove={() => {
                          setAttachments((now) =>
                            now.filter(({ key }) => key !== each.key),
                          );

                          text.current?.focus();
                        }}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="flex items-end gap-2">
              <textarea
                ref={text}
                id={textId}
                name="text"
                rows={1}
                placeholder={placeholder}

                {...suggestions.box}
                onInput={(event) => {
                  suggestions.box.onInput(event);

                  if (talk && event.currentTarget.value.includes("@pipoca")) {
                    setTarget("pi");
                  }
                }}
                onPaste={(event) => {
                  const pasted = [...event.clipboardData.files];

                  // Excel and Word put a picture of the copied cells or text next
                  // to the text itself, as HTML. A copied file has no HTML.
                  if (
                    pasted.length > 0 &&
                    !event.clipboardData.types.includes("text/html")
                  ) {
                    event.preventDefault();
                    attach(pasted);
                  }
                }}
                onKeyDown={(event) => {
                  if (isComposing(event) || suggestions.keyDown(event)) {
                    return;
                  }

                  if (sendsOnEnter(event)) {
                    event.preventDefault();
                    send(event.metaKey || event.ctrlKey ? "steer" : "followUp");
                  }
                }}
                className="max-h-72 min-h-7 min-w-0 flex-1 resize-none field-sizing-content bg-transparent pt-1 text-prose text-fg placeholder:text-fg-dim focus:outline-none"
              />
              <SendButtons
                sessionId={sessionId}
                running={running}
                disabled={uploading}
                report={report}
              />
            </div>
          </div>
          <Toolbar
            sessionId={sessionId}
            feed={feed}
            models={models}
            hiddenModels={hiddenModels}
            unavailableModels={unavailableModels}
            modelMenu={modelMenu}
            team={team}
            talk={talk}
            target={target}
            onTarget={(next) => {
              setTarget(next);
              text.current?.focus();
            }}
            running={running}
            anyFile={fileParts.length > 0}
            uploading={uploading}
            attach={attach}
            report={report}
            meter={meterParts.map(({ plugin, Component }) => (
              <span
                key={plugin}
                data-plugin={plugin}
                className="flex shrink-0 items-center gap-2 text-caption text-fg-dim empty:hidden"
              >
                <PluginBoundary name={plugin} inline>
                  <Component session={session} />
                </PluginBoundary>
              </span>
            ))}
          >
            {attachParts.map(({ plugin, Component }) => (
              <PluginBoundary key={plugin} name={plugin} inline>
                <Component
                  session={session}
                  add={(attachment) => {
                    add([attachment]);
                  }}
                />
              </PluginBoundary>
            ))}
          </Toolbar>
        </form>
      )}

      <Widgets widgets={feed.widgetsBelow} />

      {feed.footer === undefined ? (
        feed.statuses.length > 0 && (
          <footer className="px-2 text-caption text-fg-dim">
            <Styled text={feed.statuses.join(" · ")} />
          </footer>
        )
      ) : (
        <footer>
          <TerminalText text={feed.footer} className="text-fg-dim" />
        </footer>
      )}
    </div>
  );
}
