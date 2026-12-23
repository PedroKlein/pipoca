import { errorText } from "@pipoca/protocol";
import {
  defineWeb,
  type MountedSession,
  SessionSection,
  Slot,
  useSessionState,
} from "@pipoca/plugins/web";
import {
  Button,
  buttonClass,
  cn,
  ErrorText,
  Icon,
  isComposing,
  plural,
  popClass,
} from "@pipoca/ui";
import {
  Fragment,
  type ReactElement,
  useEffect,
  useMemo,
  useState,
} from "react";
import { changes } from "../plugin";
import { type DiffFile, type DiffLine, parseDiff } from "../src/diff";
import type { ChangedFile, CheckoutChanges, PullRequest } from "../src/report";
import { type DiffComment, reviewMessage } from "./comments";

// What other plugins show beside a pull request the Session opened, such as
// its checks on the git host (ADR 0051).
declare module "@pipoca/plugins/web" {
  interface Slots {
    "pullRequest.status": {
      readonly session: MountedSession;
      readonly url: string;
    };
  }
}

export const web = defineWeb(changes, {
  slots: { "session.panel": SessionChanges },
});

const none: readonly never[] = [];

// The session's changes as a section of its panel, whose detail is the diff,
// like Claude Code's diff view.
function SessionChanges({
  session,
}: {
  readonly session: MountedSession;
}): ReactElement | null {
  const found =
    useSessionState<readonly CheckoutChanges[]>(session, "changes") ?? none;

  const pullRequests =
    useSessionState<readonly PullRequest[]>(session, "pull-requests") ?? none;

  const changed = found.filter(({ files }) => files.length > 0);
  if (changed.length === 0) {
    return null;
  }

  const count = changed.reduce((sum, { fileCount }) => sum + fileCount, 0);

  return (
    <SessionSection
      name="changes"
      order={20}
      label="Changes"
      icon="git-pull-request"
      button={`Diff, ${plural(count, "file")} changed`}
      badge={String(count)}
      detail={changed.map((checkout) => (
        <Checkout
          key={checkout.name}
          checkout={checkout}
          session={session}
          pullRequest={pullRequests.find(({ name }) => name === checkout.name)}
        />
      ))}
    >
      {changed.map((checkout) => (
        <Changed key={checkout.name} checkout={checkout} />
      ))}
    </SessionSection>
  );
}

// The patch by file, and the files it leaves out for their size.
function useDiff({ files, patch }: CheckoutChanges): {
  readonly diff: readonly DiffFile[];
  readonly omitted: readonly ChangedFile[];
  readonly added: number;
  readonly removed: number;
} {
  return useMemo(() => {
    const diff = parseDiff(patch);
    const shown = new Set(diff.map(({ path }) => path));
    const omitted = files.filter(({ path }) => !shown.has(path));
    const lines = [...diff, ...omitted.flatMap((file) => file.lines ?? [])];

    return {
      diff,
      omitted,
      added: lines.reduce((sum, { added }) => sum + added, 0),
      removed: lines.reduce((sum, { removed }) => sum + removed, 0),
    };
  }, [files, patch]);
}

function Changed({
  checkout,
}: {
  readonly checkout: CheckoutChanges;
}): ReactElement {
  const { name, fileCount } = checkout;
  const { added, removed } = useDiff(checkout);

  return (
    <p className="flex items-center gap-2">
      <span className="min-w-0 flex-1 truncate">
        {[name, `${plural(fileCount, "file")} changed`]
          .filter(Boolean)
          .join(" · ")}
      </span>
      <span className="shrink-0 font-mono text-caption">
        <span className="text-done">{`+${String(added)}`}</span>{" "}
        <span className="text-failed">{`−${String(removed)}`}</span>
      </span>
    </p>
  );
}

function Checkout({
  checkout,
  session,
  pullRequest,
}: {
  readonly checkout: CheckoutChanges;
  readonly session: MountedSession;
  readonly pullRequest: PullRequest | undefined;
}): ReactElement {
  const { name, files, fileCount, pushable } = checkout;
  const { diff, omitted, added, removed } = useDiff(checkout);
  const [comments, setComments] = useState<readonly DiffComment[]>([]);
  const [sendError, setSendError] = useState<string>();
  const archived = useArchived(session);

  const review: Review = {
    comments,
    add: (path, line, removedLine, text) => {
      setComments((current) => [
        ...current,
        { checkout: name, path, line, removed: removedLine, text },
      ]);
    },
    remove: (comment) => {
      setComments((current) => current.filter((c) => c !== comment));
    },
  };

  const send = (): void => {
    setSendError(undefined);

    session.send(reviewMessage(comments)).then(
      () => {
        setComments([]);
      },
      (error: unknown) => {
        setSendError(errorText(error));
      },
    );
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-start gap-2">
        <h3 className="flex min-h-control flex-1 items-center gap-1.5 text-label text-fg-dim">
          {`${name === "" ? "Changes" : `Changes in ${name}`} (${plural(fileCount, "file")})`}
          <span className="font-mono text-mono-sm">
            <span className="text-done">+{added}</span>{" "}
            <span className="text-failed">−{removed}</span>
          </span>
        </h3>
        {pushable && !archived && (
          <PullRequestActions
            name={name}
            session={session}
            pullRequest={pullRequest}
          />
        )}
      </div>
      {diff.map((file) => (
        <FileDiff key={file.path} file={file} review={review} />
      ))}
      <Omitted files={omitted} more={fileCount - files.length} />
      {comments.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-label text-fg-dim">
          {`${plural(comments.length, "comment")} on the diff`}
          <Button variant="primary" onClick={send}>
            Send to Pi
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setComments([]);
            }}
          >
            Discard
          </Button>
          <ErrorText inline size="inherit">
            {sendError}
          </ErrorText>
        </div>
      )}
    </div>
  );
}

function Omitted({
  files,
  more,
}: {
  readonly files: readonly ChangedFile[];
  readonly more: number;
}): ReactElement | null {
  if (files.length === 0) {
    return null;
  }

  return (
    <section className="flex flex-col gap-1">
      <h4 className="text-label text-fg-dim">Too large to show here</h4>
      <ul className="rounded-md border border-line bg-code px-3 py-1.5 font-mono text-mono-sm">
        {files.map(({ path, lines }) => (
          <li key={path} className="flex justify-between gap-3">
            <span className="truncate" title={path}>
              {path}
            </span>
            {lines && (
              <span className="shrink-0">
                <span className="text-done">+{lines.added}</span>{" "}
                <span className="text-failed">−{lines.removed}</span>
              </span>
            )}
          </li>
        ))}
        {more > 0 && (
          <li className="text-fg-dim">{`and ${plural(more, "more file")}`}</li>
        )}
      </ul>
    </section>
  );
}

function useArchived(session: MountedSession): boolean {
  const [archived, setArchived] = useState(false);

  useEffect(
    () =>
      session.events((event) => {
        if (event.type === "session") {
          setArchived(event.session.archivedAt !== null);
        }
      }),
    [session],
  );

  return archived;
}

const modes = [
  { command: "", label: "Create PR" },
  { command: "draft", label: "Create draft PR" },
  { command: "compose", label: "Compose on GitHub" },
] as const;

// The Create PR button runs the session part's /pr command (ADR 0021).
function PullRequestActions({
  name,
  session,
  pullRequest,
}: {
  readonly name: string;
  readonly session: MountedSession;
  readonly pullRequest: PullRequest | undefined;
}): ReactElement {
  const [sendError, setSendError] = useState<string>();

  const run = (mode: string): void => {
    setSendError(undefined);

    session
      .send(["/pr", mode, name].filter((part) => part !== "").join(" "))
      .catch((error: unknown) => {
        setSendError(errorText(error));
      });
  };

  const problem =
    sendError ??
    (pullRequest?.status === "failed" ? pullRequest.error : undefined) ??
    (pullRequest?.status === "compose" ? pullRequest.reason : undefined);

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        {pullRequest?.status === "open" && (
          <>
            <Slot
              name="pullRequest.status"
              session={session}
              url={pullRequest.url}
            />
            <Button
              onClick={() => {
                run("");
              }}
            >
              Push
            </Button>
            <ExternalLink href={pullRequest.url}>View PR</ExternalLink>
          </>
        )}
        {pullRequest?.status === "compose" && (
          <ExternalLink href={pullRequest.url}>Open on GitHub</ExternalLink>
        )}
        {pullRequest?.status === "pushed" && (
          <span className="text-label text-fg-dim">
            Pushed {pullRequest.branch}
          </span>
        )}
        {pullRequest?.status === "working" ? (
          <Button disabled>
            <Icon name="git-pull-request" className="size-3.5" />
            Creating PR…
          </Button>
        ) : (
          pullRequest?.status !== "open" && <CreateMenu run={run} />
        )}
      </div>
      {problem !== undefined && problem !== null && (
        <ErrorText className="max-w-80 text-right">{problem}</ErrorText>
      )}
    </div>
  );
}

function CreateMenu({
  run,
}: {
  readonly run: (mode: string) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);

  return (
    <div
      className="relative flex"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <Button
        variant="primary"
        className="rounded-r-none"
        onClick={() => {
          run("");
        }}
      >
        <Icon name="git-pull-request" className="size-3.5" />
        Create PR
      </Button>
      <Button
        variant="primary"
        iconOnly
        aria-label="More ways to create a PR"
        aria-expanded={open}
        aria-haspopup="menu"
        className="rounded-l-none border-l-on-accent/30"
        onClick={() => {
          setOpen(!open);
        }}
      >
        <Icon name="chevron-down" className="size-3.5" />
      </Button>
      {open && (
        <ul
          role="menu"
          className={cn(popClass, "absolute top-full right-0 z-10 mt-1 w-48")}
        >
          {modes.map(({ command, label }) => (
            <li key={command} role="none">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  run(command);
                }}
                className="w-full cursor-pointer rounded-md px-3 py-1.5 text-left text-ui text-fg hover:bg-hover"
              >
                {label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ExternalLink({
  href,
  children,
}: {
  readonly href: string;
  readonly children: string;
}): ReactElement {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={buttonClass()}>
      {children}
      <Icon name="external-link" className="size-3.5" />
    </a>
  );
}

const lineStyles: Readonly<Record<DiffLine["kind"], string>> = {
  add: "bg-done-tint",
  remove: "bg-failed-tint",
  context: "",
  note: "text-fg-dim italic",
};

const marks: Readonly<Record<DiffLine["kind"], string>> = {
  add: "+",
  remove: "−",
  context: " ",
  note: " ",
};

interface Review {
  readonly comments: readonly DiffComment[];
  readonly add: (
    path: string,
    line: number,
    removed: boolean,
    text: string,
  ) => void;
  readonly remove: (comment: DiffComment) => void;
}

function FileDiff({
  file,
  review,
}: {
  readonly file: DiffFile;
  readonly review: Review;
}): ReactElement {
  const [drafting, setDrafting] = useState<string>();
  const comments = review.comments.filter(({ path }) => path === file.path);

  return (
    <details open className="rounded-md border border-line bg-code">
      <summary className="sticky top-0 flex cursor-pointer items-center justify-between gap-3 rounded-t-md border-b border-line bg-elevated px-3 py-1.5 font-mono text-mono-sm text-fg">
        <span className="truncate">{file.path}</span>
        {file.hunks.length > 0 && (
          <span className="shrink-0">
            <span className="text-done">+{file.added}</span>{" "}
            <span className="text-failed">−{file.removed}</span>
          </span>
        )}
      </summary>
      {file.notes.length > 0 && (
        <p className="px-3 py-1.5 font-sans text-label text-fg-dim">
          {file.notes.join(" · ")}
        </p>
      )}
      <table className="w-full border-collapse font-mono text-mono-sm">
        {file.hunks.map((hunk) => (
          <tbody key={hunk.header}>
            <tr>
              <td
                colSpan={4}
                className="bg-accent-tint px-3 py-0.5 text-fg-dim"
              >
                {hunk.header}
              </td>
            </tr>
            {hunk.lines.map((line, index) => {
              const at = line.newLine ?? line.oldLine;
              const removed = line.kind === "remove";

              const row =
                at === undefined
                  ? `note-${String(index)}`
                  : `${removed ? "old" : "new"}-${String(at)}`;

              const where = `${file.path} ${removed ? "removed " : ""}line ${String(at)}`;

              return (
                <Fragment key={row}>
                  <tr className={cn("group/line", lineStyles[line.kind])}>
                    <td className="w-10 px-2 text-right text-fg-dim select-none">
                      {line.oldLine}
                    </td>
                    <td className="w-10 px-2 text-right text-fg-dim select-none">
                      {line.newLine}
                    </td>
                    <td className="w-5 text-fg-dim select-none">
                      {at === undefined || line.kind === "note" ? (
                        marks[line.kind]
                      ) : (
                        <button
                          type="button"
                          aria-label={`Comment on ${where}`}
                          onClick={() => {
                            setDrafting(row);
                          }}
                          className="flex size-4 cursor-pointer items-center justify-center rounded-sm text-fg-dim opacity-0 group-hover/line:bg-accent group-hover/line:text-on-accent group-hover/line:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                        >
                          <Icon name="plus" className="size-3" />
                        </button>
                      )}
                    </td>
                    <td className="pr-3 whitespace-pre-wrap">{line.text}</td>
                  </tr>
                  {comments
                    .filter(
                      (comment) =>
                        comment.line === at && comment.removed === removed,
                    )
                    .map((comment, number) => (
                      <tr key={`comment-${String(number)}`}>
                        <td colSpan={4} className="px-3 py-1.5">
                          <div className="flex items-start gap-2 rounded-md border border-line bg-elevated px-3 py-2 font-sans text-ui text-fg">
                            <span className="flex-1 whitespace-pre-wrap">
                              {comment.text}
                            </span>
                            <Button
                              variant="ghost"
                              size="xs"
                              iconOnly
                              aria-label={`Delete comment on ${where}`}
                              onClick={() => {
                                review.remove(comment);
                              }}
                            >
                              <Icon name="x" className="size-3.5" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  {at !== undefined && drafting === row && (
                    <tr>
                      <td colSpan={4} className="px-3 py-1.5">
                        <CommentForm
                          label={`Comment on ${where}`}
                          onSave={(text) => {
                            review.add(file.path, at, removed, text);
                            setDrafting(undefined);
                          }}
                          onCancel={() => {
                            setDrafting(undefined);
                          }}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        ))}
      </table>
    </details>
  );
}

function CommentForm({
  label,
  onSave,
  onCancel,
}: {
  readonly label: string;
  readonly onSave: (text: string) => void;
  readonly onCancel: () => void;
}): ReactElement {
  const [text, setText] = useState("");

  const save = (): void => {
    if (text.trim() !== "") {
      onSave(text);
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      className="flex flex-col gap-2 rounded-md border border-accent bg-elevated p-2 font-sans"
    >
      <textarea
        aria-label={label}
        autoFocus
        rows={2}
        value={text}
        placeholder="Leave a comment for Pi"
        onChange={(event) => {
          setText(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !isComposing(event)) {
            event.preventDefault();
            save();
          }

          if (event.key === "Escape") {
            event.stopPropagation();
            onCancel();
          }
        }}
        className="resize-none bg-transparent text-ui text-fg placeholder:text-fg-dim focus:outline-none"
      />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" disabled={text.trim() === ""}>
          Add comment
        </Button>
      </div>
    </form>
  );
}
