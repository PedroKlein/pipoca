import {
  type AreaItem,
  AreaLayout,
  Avatar,
  Badge,
  cn,
  EmptyState,
  Icon,
  linkCardClass,
  Page,
  Row,
  Rows,
} from "@pipoca/ui";
import type { ReactElement, ReactNode } from "react";
import { AccountsPage } from "./accounts/accounts";
import { useDisplayName, useMe, useQuery } from "../data/hooks";
import { EnvironmentsPage } from "./environments/environments";
import { GeneralPage } from "./general/general";
import { PluginBoundary } from "../plugin-boundary";
import { enabledPlugins, PluginSettings } from "../plugins";
import { ProfilesPage } from "./profiles/profiles";
import { href } from "../router";
import { SetupsPage } from "./setups/setups";
import { TokensPage } from "./tokens/tokens";
import {
  type Entry,
  pluginPages,
  ServerPageView,
  serverPages,
} from "./server-pages";

interface Group {
  readonly label: string;
  readonly entries: readonly Entry[];
}

// The server pages a phone's menu keeps in view; the rest go under More.
const upfront = new Set(["people", "integrations"]);

// Settings is grouped by who it is for, and only admins see the server's
// pages (ADR 0063).
function groups(admin: boolean, team: boolean): readonly Group[] {
  return [
    {
      label: "You",
      entries: [
        { page: "general", label: "General" },
        { page: "accounts", label: "Accounts" },
        ...pluginPages("you"),
        { page: "tokens", label: "Access tokens" },
      ],
    },
    {
      label: "Workspace",
      entries: [
        { page: "environments", label: "Environments" },
        { page: "profiles", label: "Profiles" },
        ...pluginPages("workspace"),
        { page: "import", label: "Import and export" },
      ],
    },
    ...(admin
      ? [{ label: "Server, for admins", entries: serverPages(team) }]
      : []),
  ];
}

export function SettingsLayout({
  page,
  rest,
}: {
  // "" on a phone's menu of the pages.
  readonly page: string;
  readonly rest: string;
}): ReactElement {
  const { user, admin, team } = useMe();
  const shown = useDisplayName();
  const open = page === "" ? "general" : page;
  const environments = useQuery("environments.list").data;
  const profiles = useQuery("profiles.list").data;
  const everyone = useQuery("people.list").data;
  const installed = useQuery("plugins.list").data ?? [];
  const failed = installed.filter(({ state }) => state === "failed").length;

  const newer = useQuery("server.update", undefined, { enabled: admin }).data;

  const update = newer !== undefined && newer.newer.length > 0 && (
    <Badge state="waiting">{newer.newer[0]?.version}</Badge>
  );

  const more = admin
    ? serverPages(team).filter((entry) => !upfront.has(entry.page))
    : [];

  const counts: Readonly<Record<string, number | undefined>> = {
    environments: environments?.length,
    profiles: profiles?.length,
    people: everyone?.length,
  };

  const statuses: Readonly<Record<string, ReactNode>> = {
    integrations: <Badge state="done">On</Badge>,
    updates: update,
    plugins: failed > 0 && <Badge state="failed">{failed} failed</Badge>,
  };

  const itemOf = (entry: Entry): AreaItem => ({
    href: href("settings", { page: entry.page }),
    label: entry.label,
    current: entry.page === open,
  });

  const shared = admin
    ? serverPages(team).find((entry) => entry.page === open)
    : undefined;

  const content = (): ReactNode => {
    switch (open) {
      case "more":
        return (
          <Page title="More">
            <Rows label="More">
              {more.map((entry) => (
                <Row
                  key={entry.page}
                  title={
                    <a
                      href={href("settings", { page: entry.page })}
                      className="hover:underline focus-visible:underline"
                    >
                      {entry.label}
                    </a>
                  }
                >
                  {statuses[entry.page]}
                </Row>
              ))}
            </Rows>
          </Page>
        );
      case "profiles":
        return <ProfilesPage selected={rest} />;
      case "import":
        return <SetupsPage tab={rest} />;
      case "environments":
        return <EnvironmentsPage selected={rest} />;
      case "accounts":
        return <AccountsPage />;
      case "tokens":
        return <TokensPage />;
      case "general":
        return <GeneralPage />;
    }

    if (shared !== undefined) {
      return <ServerPageView page={open} rest={rest} />;
    }

    const part = enabledPlugins().find(
      ({ plugin, settings }) => plugin.id === open && settings !== undefined,
    );

    if (part) {
      return (
        <Page>
          <PluginBoundary name={open}>
            <PluginSettings key={open} part={part} />
          </PluginBoundary>
        </Page>
      );
    }

    return (
      <Page title="Page not found">
        <EmptyState>
          Nothing in Settings has this address. It may be the page of a plugin
          that is off.
        </EmptyState>
      </Page>
    );
  };

  return (
    <AreaLayout
      label="Settings"
      back={{ href: href("home"), label: "Back to Pipoca" }}
      heading="Settings"
      groups={groups(admin, team).map((group) => ({
        label: group.label,
        items: group.entries.map((entry) => ({
          ...itemOf(entry),
          ...(entry.page === "updates" && { status: update }),
        })),
      }))}
      menuGroups={groups(admin, team).map((group) => ({
        label: group.label,
        items: [
          ...group.entries
            .filter((entry) => !more.some((each) => each.page === entry.page))
            .map((entry) => {
              const count = counts[entry.page];

              return {
                ...itemOf(entry),
                ...(count !== undefined && { count }),
                status: statuses[entry.page],
              };
            }),
          ...(group.entries.some((entry) => entry.page === more[0]?.page)
            ? [
                {
                  href: href("settings", { page: "more" }),
                  label: "More",
                  hint: more.map(({ label }) => label).join(", "),
                },
              ]
            : []),
        ],
      }))}
      phone="menu"
      menuOpen={page === ""}
      menuHref={href("settings")}
      menuTop={
        <a
          href={href("settings", { page: "general" })}
          className={cn("mt-1 flex items-center gap-3 p-3.5", linkCardClass)}
        >
          <Avatar name={shown} size="lg" className="size-10 text-ui" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-ui font-medium text-fg-strong">{shown}</span>
            <span className="text-label text-fg-dim">
              {admin ? `Admin · @${user.name}` : `@${user.name}`}
            </span>
          </span>
          <Icon name="chevron-right" className="text-fg-dim" />
        </a>
      }
    >
      {content()}
    </AreaLayout>
  );
}
