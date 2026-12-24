import { errorText, piTerminal, unreachableText } from "@pipoca/protocol";
import {
  type EmbeddedSessionProps,
  hashParts,
  FilesMenu,
  FilesMenuHost,
  SessionPanel,
} from "@pipoca/plugins/web";
import { type ReactElement, useEffect, useEffectEvent, useState } from "react";
import { request } from "../data/client";
import { invalidate, useMe, usePersonName, useQuery } from "../data/hooks";
import { shortName } from "../names";
import { PrimaryView } from "../primary";
import { href, navigate } from "../router";
import { ChatView } from "./chat/chat-view";
import { Composer, type Replying } from "./composer/composer";
import { prefillComposer } from "./composer/prefill";
import { emptyFeed, type Feed, feedReader, followEvents } from "./feed";
import { AboutSection, Header } from "./header";
import { RepositoriesSection } from "./repositories";
import { MoveDialog } from "./move-team";
import { usePluginSections } from "./plugin-parts";
import { PresenceLine, usePresence, useTyping } from "./presence";
import { SessionActions } from "./session-actions";
import { sessionChannel } from "./session-channel";
import { SessionNotFound } from "./session-not-found";
import {
  ArchivedNotice,
  ConnectionNotice,
  PagesNotice,
  PiViewNotice,
  ProblemNotice,
  StartFailedNotice,
  UiActionNotice,
} from "./session-notices";
import { AccessDialog, steers, talks } from "./team-access";
import { neverStarted, StartOver } from "./start-over";
import { TerminalScreen, TerminalView } from "./terminal/terminal-view";
import type { View } from "./view-switch";

export function SessionView({
  sessionId,
  onMenu,
  layout = "full",
  title: shownTitle,
  crumb,
  actions,
  menu = [],
}: {
  readonly sessionId: string;
  readonly onMenu?: () => void;
} & Omit<EmbeddedSessionProps, "sessionId" | "layout"> &
  Partial<Pick<EmbeddedSessionProps, "layout">>): ReactElement {
  const primary = layout === "full";
  const [feed, setFeed] = useState<Feed>(emptyFeed);
  const [view, setView] = useState<View>("chat");
  const [limiting, setLimiting] = useState(false);
  const [moving, setMoving] = useState(false);
  const { user, admin, team: hasTeam } = useMe();
  const me = { id: user.id, admin, team: hasTeam };
  const [problem, setProblem] = useState<string>();
  const [channel] = useState(() => sessionChannel(sessionId));

  const sessionChanged = useEffectEvent(() => {
    invalidate(["sessions"]);
  });

  const reportError = (error: unknown): void => {
    setProblem(errorText(error));
  };

  useEffect(() => {
    const reader = feedReader({
      dispatch: channel.dispatch,
      onChange: setFeed,
      onSession: () => {
        sessionChanged();
      },
    });

    // Reached again, so a failure to reach the server is over.
    const open = (): void => {
      reader.open();
      setProblem((now) => (now === unreachableText ? undefined : now));
    };

    return followEvents(
      sessionId,
      { ...reader, open },
      (url) => new EventSource(url),
    );
  }, [sessionId, channel]);

  const { session } = feed;

  // A team Session runs on a team Environment, which only the team's list has.
  const environments =
    useQuery(
      "environments.list",
      session?.ownedBy === "team" ? { query: { scope: "team" } } : {},
    ).data ?? [];

  const environment = environments.find(
    ({ id }) => id === session?.environmentId,
  );

  const place = session ? shortName(session.workspace) : "";
  const named = feed.title ?? session?.title ?? undefined;
  const title = shownTitle ?? named ?? place;

  const archived = session !== undefined && session.archivedAt !== null;
  const watching = session !== undefined && !steers(session, me);

  const team = session?.ownedBy === "team";
  const talk = session !== undefined && talks(session);
  const present = usePresence(sessionId, talk);
  const typed = useTyping(sessionId, talk);
  const [sends, setSends] = useState(0);
  const [replying, setReplying] = useState<Replying>();
  const nameOf = usePersonName();

  const startsOver =
    !watching &&
    !archived &&
    feed.items.length === 0 &&
    session !== undefined &&
    neverStarted(session);

  const limits =
    session?.ownedBy === "team" && (me.admin || session.startedBy === me.id);

  // Team work opens inside the team's area, whichever link led to it.
  useEffect(() => {
    const { page, over } = hashParts(location.hash);

    if (primary && team && page === href("session", { id: sessionId })) {
      navigate(
        `${href("teamSession", { id: sessionId })}${over === undefined ? "" : `?${over}`}`,
        { replace: true },
      );
    }
  }, [primary, team, sessionId]);

  const shown = archived ? "chat" : view;

  const pageTitle = shownTitle ?? named;

  useEffect(() => {
    if (!primary) {
      return undefined;
    }

    document.title =
      pageTitle === undefined ? "Pipoca" : `${pageTitle} · Pipoca`;

    return () => {
      document.title = "Pipoca";
    };
  }, [pageTitle, primary]);

  const pluginSections = usePluginSections(team, channel.session);

  // The fork starts from this Session's branch, so it gets what was pushed
  // or, on the same machine, committed. From a message, that message comes
  // back in the fork's composer.
  const forkSession = async (
    entry?: string,
    personal = false,
    draft = "",
  ): Promise<void> => {
    try {
      const fork = await request("sessions.create", {
        body: {
          from: { session: sessionId, ...(entry !== undefined && { entry }) },
          ...(personal && { personal }),
        },
      });

      const editorText = fork.editorText ?? draft;

      if (editorText !== "") {
        prefillComposer(fork.id, editorText);
      }

      navigate(
        href(team && !personal ? "teamSession" : "session", { id: fork.id }),
      );
    } catch (error) {
      reportError(error);
    }
  };

  if (feed.missing) {
    return <SessionNotFound primary={primary} crumb={crumb} onMenu={onMenu} />;
  }

  return (
    <PrimaryView value={primary}>
      <div className="flex min-h-0 min-w-0 flex-1">
        <SessionPanel>
          <FilesMenuHost>
            <section
              id={primary ? "session" : undefined}
              aria-label={title}
              className="flex min-h-0 min-w-0 flex-1 flex-col"
            >
              <FilesMenu />
              {session && pluginSections}
              <RepositoriesSection session={session} archived={archived} />
              <AboutSection feed={feed} environments={environments} />
              <Header
                primary={primary}
                shown={shown}
                feed={feed}
                title={title}
                crumb={crumb}
                archived={archived}
                view={view}
                onView={setView}
                onMenu={onMenu}
                actions={actions}
                menu={
                  session && (
                    <SessionActions
                      session={session}
                      feed={feed}
                      team={team}
                      hasTeam={me.team}
                      limits={limits}
                      archived={archived}
                      report={reportError}
                      onFork={(entry, personal) => {
                        void forkSession(entry, personal);
                      }}
                      onLimit={() => {
                        setLimiting(true);
                      }}
                      onMove={() => {
                        setMoving(true);
                      }}
                      extra={menu}
                    />
                  )
                }
              />

              {shown === "terminal" && (
                <TerminalView
                  sessionId={sessionId}
                  terminals={feed.terminals}
                />
              )}
              {shown === "pi" && (
                <TerminalScreen
                  sessionId={sessionId}
                  terminalId={piTerminal}
                  onClosed={() => {
                    setView("chat");
                  }}
                />
              )}
              <div
                hidden={shown !== "chat"}
                className="flex min-h-0 min-w-0 flex-1 flex-col"
              >
                <ChatView
                  feed={feed}
                  place={place}
                  hidden={shown !== "chat"}
                  sends={sends}
                  session={channel.session}
                  {...(talk &&
                    !watching &&
                    !archived && {
                      onReply: (quote) => {
                        setReplying({
                          quote,
                          by:
                            quote.from === "pi"
                              ? "Pi"
                              : (nameOf(quote.from) ?? "Someone"),
                        });
                      },
                    })}
                />
                {session && !archived && (
                  <StartFailedNotice
                    session={session}
                    startsOver={startsOver}
                  />
                )}
                {!archived && (
                  <PagesNotice
                    sessionId={sessionId}
                    pages={feed.pages}
                    report={reportError}
                  />
                )}
                <UiActionNotice
                  uiAction={archived ? undefined : feed.uiAction}
                  goes={primary && shown === "chat"}
                />
                {!archived && (
                  <PiViewNotice
                    piView={feed.piView}
                    onOpen={() => {
                      setView("pi");
                    }}
                  />
                )}
                {!archived && <PresenceLine people={present} me={me.id} />}
                <ConnectionNotice lost={!feed.connected} />
                <ProblemNotice
                  problem={problem}
                  onDismiss={() => {
                    setProblem(undefined);
                  }}
                />
                {session && startsOver && <StartOver session={session} />}
                {session && archived && !watching && (
                  <ArchivedNotice session={session} report={reportError} />
                )}
                <div onInput={typed} className="contents">
                  <Composer
                    sessionId={sessionId}
                    session={channel.session}
                    feed={feed}
                    models={environment?.models ?? []}
                    hiddenModels={environment?.hiddenModels ?? []}
                    unavailableModels={environment?.unavailableModels ?? []}
                    hidden={archived || watching || startsOver}
                    report={reportError}
                    onSend={() => {
                      setProblem(undefined);
                      setSends((count) => count + 1);
                    }}
                    team={team}
                    talk={talk}
                    replying={replying}
                    onReplied={() => {
                      setReplying(undefined);
                    }}
                    onFork={(draft) => {
                      void forkSession(undefined, false, draft);
                    }}
                  />
                </div>
                {watching && !archived && (
                  <p
                    role="status"
                    className="mx-auto w-full max-w-chat px-4 pb-4 text-label text-fg-dim"
                  >
                    This team work is view-only. You can follow along while
                    whoever started it steers.
                  </p>
                )}
              </div>
              {session && limits && (
                <AccessDialog
                  session={session}
                  open={limiting}
                  onClose={() => {
                    setLimiting(false);
                  }}
                />
              )}
              {session && !team && (
                <MoveDialog
                  session={session}
                  items={feed.items}
                  busy={
                    session.status === "running" ||
                    session.status === "starting" ||
                    session.status === "queued"
                  }
                  open={moving}
                  onClose={() => {
                    setMoving(false);
                  }}
                />
              )}
            </section>
          </FilesMenuHost>
        </SessionPanel>
      </div>
    </PrimaryView>
  );
}
