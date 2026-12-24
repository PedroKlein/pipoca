import {
  type ReactElement,
  type ReactNode,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useMe, useQuery } from "../data/hooks";
import { useSettledNotices } from "./settled-notices";
import { Drawer } from "./drawer";
import { Home } from "./home";
import { NewSessionDialog } from "./new-session";
import { type FirstMessage, listenNewSession } from "./new-session-text";
import { PluginBoundary } from "../plugin-boundary";
import { fillsOf, navEntries, PluginShell, sessionHref } from "../plugins";
import { href, navigate, type Route, useRoute } from "../router";
import { SessionView } from "../session/session-view";
import { SettingsLayout } from "../settings/layout";
import { SetupWizard } from "../setup/wizard";
import { Sidebar } from "./sidebar";
import { TeamHub } from "../team/hub";
import { isBare, PluginPage } from "./plugin-page";

export function App(): ReactElement {
  const { user, team } = useMe();

  const viewer = useMemo(
    () => ({
      person: { id: user.id, name: user.name, admin: user.admin },
      team,
    }),
    [user.id, user.name, user.admin, team],
  );

  return (
    <PluginShell viewer={viewer}>
      <Screens />
      <Overlays />
    </PluginShell>
  );
}

// What plugins show over every page, such as an artifact the address opens.
function Overlays(): ReactElement {
  return (
    <>
      {fillsOf("overlay").map(({ plugin, Component }) => (
        <PluginBoundary key={plugin} name={plugin}>
          <Component />
        </PluginBoundary>
      ))}
    </>
  );
}

function Screens(): ReactElement {
  const route = useRoute();
  const { team } = useMe();
  const setup = useQuery("me.setup").data;

  // A finished Session is told about from either workspace.
  const own =
    useQuery("sessions.list", { query: { archived: false, plugins: true } })
      .data ?? [];

  useSettledNotices(
    own,
    route.name === "session" || route.name === "teamSession"
      ? route.params.id
      : "",
  );

  // The wizard stays until it is left, while finishing the server's setup
  // and then the person's changes what the server says is left to do.
  const [settingUp, setSettingUp] = useState(
    setup !== undefined && !setup.finished,
  );

  const [showArchived, setShowArchived] = useState(false);

  // A solo install has no wizard: Home lists what is left (ADR 0089).
  // Setup steps link into Settings, and it waits behind it.
  if (
    team &&
    ((settingUp && route.name !== "settings") || route.name === "getStarted")
  ) {
    return (
      <SetupWizard
        key={route.name === "getStarted" ? route.params.step : ""}
        start={route.name === "getStarted" ? route.params.step : undefined}
        onLeave={() => {
          setSettingUp(false);
        }}
      />
    );
  }

  if (route.name === "settings") {
    return (
      <Area>
        <SettingsLayout page={route.params.page} rest={route.params.rest} />
      </Area>
    );
  }

  if (route.name.startsWith("team") && team) {
    return (
      <Area>
        <TeamHub route={route} />
      </Area>
    );
  }

  return (
    <Work
      route={route}
      showArchived={showArchived}
      onShowArchived={setShowArchived}
    />
  );
}

function Area({ children }: { readonly children: ReactNode }): ReactElement {
  return (
    <div
      data-area
      className="flex h-dvh overflow-hidden bg-bg font-sans text-ui text-fg"
    >
      {children}
      {fillsOf("dock").map(({ plugin, Component }) => (
        <PluginBoundary key={plugin} name={plugin}>
          <Component />
        </PluginBoundary>
      ))}
    </div>
  );
}

// A person's own work: the sidebar beside home, a Session or a plugin's page.
const noFirstMessage: FirstMessage = { text: "", attachments: [] };

function Work({
  route,
  showArchived,
  onShowArchived,
}: {
  readonly route: Route;
  readonly showArchived: boolean;
  readonly onShowArchived: (show: boolean) => void;
}): ReactElement {
  const [creating, setCreating] = useState(false);
  const [first, setFirst] = useState<FirstMessage>(noFirstMessage);
  const [drawer, setDrawer] = useState(false);
  const [drawerRoute, setDrawerRoute] = useState(route);

  const sessions =
    useQuery("sessions.list", {
      query: { archived: showArchived, plugins: true },
    }).data ?? [];

  const opened = route.name === "session" ? route.params.id : "";

  if (drawerRoute !== route) {
    setDrawerRoute(route);
    setDrawer(false);
  }

  const listed = sessions.find(({ id }) => id === opened);
  const shownAt = listed ? sessionHref(listed) : undefined;

  const moved =
    shownAt === href("session", { id: opened }) ? undefined : shownAt;

  // A Session a plugin shows opens in the plugin's page (ADR 0028).
  useEffect(() => {
    if (moved !== undefined) {
      navigate(moved, { replace: true });
    }
  }, [moved]);

  const openDrawer = (): void => {
    setDrawer(true);
  };

  const newSession = (): void => {
    setFirst(noFirstMessage);
    setCreating(true);
  };

  useEffect(
    () =>
      listenNewSession((asked) => {
        setFirst(asked);
        setCreating(true);
      }),
    [],
  );

  const content = (): ReactElement => {
    if (route.name === "plugin") {
      return (
        <PluginPage
          key={route.params.name}
          name={route.params.name}
          path={route.params.path}
          onMenu={openDrawer}
        />
      );
    }

    if (route.name === "session" && moved === undefined) {
      return (
        <SessionView key={opened} sessionId={opened} onMenu={openDrawer} />
      );
    }

    if (route.name === "session") {
      return <div className="flex-1" />;
    }

    return (
      <Home
        step={route.name === "getStarted" ? route.params.step : undefined}
        onMenu={openDrawer}
      />
    );
  };

  if (route.name === "plugin" && isBare(route.params.name, route.params.path)) {
    return (
      <Area>
        <main className="flex min-w-0 flex-1 flex-col">{content()}</main>
      </Area>
    );
  }

  return (
    <Area>
      <Drawer
        open={drawer}
        onClose={() => {
          setDrawer(false);
        }}
      >
        <Sidebar
          nav={navEntries()}
          route={route}
          sessions={sessions}
          showArchived={showArchived}
          onShowArchived={onShowArchived}
          onNewSession={newSession}
        />
      </Drawer>

      <main inert={drawer} className="flex min-w-0 flex-1 flex-col">
        {content()}
      </main>

      <NewSessionDialog
        open={creating}
        text={first.text}
        attachments={first.attachments}
        onClose={() => {
          setCreating(false);
        }}
      />
    </Area>
  );
}
