import type { OpenedPage, Session } from "@pipoca/protocol";
import { Button, Code, ErrorText, Icon, Notice } from "@pipoca/ui";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { command, request } from "../data/client";
import { useAction } from "../data/hooks";
import { addressHref, navigate } from "../router";
import type { Feed } from "./feed";
import { pageLink } from "./page-link";

export function PagesNotice({
  sessionId,
  pages,
  report,
}: {
  readonly sessionId: string;
  readonly pages: readonly OpenedPage[];
  readonly report: (error: unknown) => void;
}): ReactElement | null {
  if (pages.length === 0) {
    return null;
  }

  return (
    <ul
      aria-label="Opened pages"
      className="mx-auto flex w-full max-w-chat flex-col gap-1 px-4 pb-2 text-label text-fg-dim"
    >
      {pages.map((page) => (
        <li key={page.id} className="flex items-center gap-3">
          <Icon name="external-link" />
          <span className="min-w-0 flex-1 truncate font-mono">
            {page.url.replace(/^https?:\/\//, "")}
          </span>
          <a
            href={pageLink(sessionId, page.url)}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-control items-center rounded-md border border-line bg-elevated px-3 text-ui font-medium text-fg hover:border-line-strong hover:bg-hover pointer-coarse:min-h-touch"
          >
            Open
          </a>
          <Button
            variant="ghost"
            iconOnly
            aria-label="Dismiss"
            onClick={() => {
              command(sessionId, { type: "close_page", id: page.id }).catch(
                report,
              );
            }}
          >
            <Icon name="x" />
          </Button>
        </li>
      ))}
    </ul>
  );
}

// What a meta-session's tool opened (ADR 0035). A wide screen goes there at
// once; a phone offers it instead, so the chat stays where it is.
// What a meta-session's tool opened (ADR 0035). The main chat on a wide
// screen goes there at once; anywhere else it is offered instead, so the
// chat stays where it is. The region stays mounted so readers announce it.
export function UiActionNotice({
  uiAction,
  goes,
}: {
  readonly uiAction: Feed["uiAction"];
  readonly goes: boolean;
}): ReactElement {
  const [dismissed, setDismissed] = useState<number>();
  const handled = useRef<number>(undefined);
  const wide = goes && matchMedia("(width >= 48rem)").matches;

  useEffect(() => {
    if (uiAction === undefined || handled.current === uiAction.key) {
      return;
    }

    handled.current = uiAction.key;

    if (goes && matchMedia("(width >= 48rem)").matches) {
      navigate(addressHref(uiAction.action.route));
    }
  }, [uiAction, goes]);

  const offered =
    uiAction !== undefined && !wide && uiAction.key !== dismissed
      ? uiAction.action
      : undefined;

  return (
    <div role="status" className="mx-auto w-full max-w-chat px-4">
      {offered && (
        <div className="flex items-center gap-3 pb-2 text-label text-fg-dim">
          <span className="min-w-0 flex-1 truncate">Open {offered.label}?</span>
          <a
            href={addressHref(offered.route)}
            className="inline-flex h-control items-center rounded-md border border-line bg-elevated px-3 text-ui font-medium text-fg hover:border-line-strong hover:bg-hover pointer-coarse:min-h-touch"
          >
            Open
          </a>
          <Button
            variant="ghost"
            iconOnly
            aria-label="Dismiss"
            onClick={() => {
              setDismissed(uiAction?.key);
            }}
          >
            <Icon name="x" />
          </Button>
        </div>
      )}
    </div>
  );
}

export function PiViewNotice({
  piView: { attached, dialog },
  onOpen,
}: {
  readonly piView: Feed["piView"];
  readonly onOpen: () => void;
}): ReactElement | null {
  if (!attached && dialog === null) {
    return null;
  }

  return (
    <p
      role="status"
      className="mx-auto flex w-full max-w-chat items-center gap-3 px-4 pb-2 text-label text-fg-dim"
    >
      <span className="min-w-0 flex-1">
        {dialog === null
          ? "Pi is open in a Pi view, so extension dialogs show there."
          : `Pi is asking in the Pi view: ${dialog}`}
      </span>
      <Button variant="ghost" onClick={onOpen}>
        Open Pi view
      </Button>
    </p>
  );
}

// An error written for people, rather than what a program printed.
const sentence = /^[A-Z][^\n]{0,240}\.$/;

// Why a Session didn't start, and a way to start it again in place unless its
// first message is back in the box below.
export function StartFailedNotice({
  session,
  startsOver,
}: {
  readonly session: Session;
  readonly startsOver: boolean;
}): ReactElement | null {
  const retry = useAction(async () =>
    request("sessions.restart", { params: { id: session.id } }),
  );

  if (session.status !== "failed") {
    return null;
  }

  const plain = session.error !== null && sentence.test(session.error);

  return (
    <div className="mx-auto w-full max-w-chat px-4 pb-2">
      <Notice
        tone="failed"
        title="This Session couldn't start"
        action={
          startsOver ? undefined : (
            <Button
              disabled={retry.pending}
              onClick={() => {
                void retry.run();
              }}
            >
              <Icon name="rotate-ccw" />
              Retry
            </Button>
          )
        }
      >
        {plain && <p>{session.error}</p>}
        {startsOver && (
          <p>
            {session.firstMessage !== null &&
              "Your task is back in the box below. "}
            Pick another folder there, or try again.
          </p>
        )}
        {session.error !== null && !plain && (
          <Code
            wrap
            label="Start error"
            className="mt-2 max-h-60 overflow-y-auto"
          >
            {session.error}
          </Code>
        )}
        <ErrorText className="mt-2">{retry.error}</ErrorText>
      </Notice>
    </div>
  );
}

// A short drop, such as a proxy ending the stream, isn't worth a word.
const quietDropMs = 2000;

export function ConnectionNotice({
  lost,
}: {
  readonly lost: boolean;
}): ReactElement {
  return (
    <div
      role="status"
      className="mx-auto w-full max-w-chat px-4 pb-2 empty:hidden"
    >
      {lost && <Reconnecting />}
    </div>
  );
}

function Reconnecting(): ReactElement | null {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setShown(true);
    }, quietDropMs);

    return () => {
      clearTimeout(timer);
    };
  }, []);

  return shown ? (
    <Notice tone="waiting" title="Connection lost">
      What you see may be out of date. Reconnecting…
    </Notice>
  ) : null;
}

// What the person's last action failed with, beside where they act.
export function ProblemNotice({
  problem,
  onDismiss,
}: {
  readonly problem: string | undefined;
  readonly onDismiss: () => void;
}): ReactElement | null {
  if (problem === undefined) {
    return null;
  }

  return (
    <div className="mx-auto w-full max-w-chat px-4 pb-2">
      <Notice
        tone="failed"
        action={
          <Button
            variant="ghost"
            size="xs"
            iconOnly
            aria-label="Dismiss the error"
            onClick={onDismiss}
          >
            <Icon name="x" className="size-3.5" />
          </Button>
        }
      >
        {problem}
      </Notice>
    </div>
  );
}

// In the composer's place once a Session is archived, with the way back.
export function ArchivedNotice({
  session,
  report,
}: {
  readonly session: Session;
  readonly report: (error: unknown) => void;
}): ReactElement {
  const back = useRef<HTMLButtonElement>(null);

  // Archiving from the menu takes the menu's focus with it.
  useEffect(() => {
    if (document.activeElement === document.body) {
      back.current?.focus();
    }
  }, []);

  return (
    <div className="mx-auto w-full max-w-chat px-4 pb-4">
      <Notice
        role="status"
        icon="archive"
        // A plugin archives its own Sessions, such as with their Project.
        action={
          session.plugin === null && (
            <Button
              ref={back}
              onClick={() => {
                request("sessions.update", {
                  params: { id: session.id },
                  body: { archived: false },
                }).catch(report);
              }}
            >
              Unarchive
            </Button>
          )
        }
      >
        This Session is archived.
      </Notice>
    </div>
  );
}
