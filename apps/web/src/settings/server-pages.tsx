import type { Scoped, SettingsGroup } from "@pipoca/plugins/web";
import { Page } from "@pipoca/ui";
import type { ReactElement } from "react";
import { PeoplePage } from "./people/people";
import { PluginBoundary } from "../plugin-boundary";
import { enabledPlugins, PluginSettings, pluginTitle } from "../plugins";
import { href } from "../router";
import { showsFor } from "../scope";
import { ConfigurationPage } from "./configuration/configuration";
import { PluginsPage } from "./plugins/plugins";
import { IntegrationsPage } from "./integrations/integrations";
import { PrivateHostsPage } from "./private-hosts/private-hosts";
import { UpdatesPage } from "./updates/updates";

// A page of Settings, by its part of the address after settings/.
export interface Entry extends Scoped {
  readonly page: string;
  readonly label: string;
}

export function pluginPages(group: SettingsGroup): readonly Entry[] {
  return enabledPlugins().flatMap(({ plugin: { id }, settings }) =>
    settings?.group === group ? [{ page: id, label: pluginTitle(id) }] : [],
  );
}

// The pages the whole server shares, for personal and team work alike.
export function serverPages(team: boolean): readonly Entry[] {
  const pages: readonly Entry[] = [
    { page: "people", label: "People", only: "team" },
    ...pluginPages("server"),
    { page: "private-hosts", label: "Private hosts" },
    ...(pluginPages("integrations").length > 0
      ? [{ page: "integrations", label: "Integrations" }]
      : []),
    { page: "plugins", label: "Plugins" },
    { page: "configuration", label: "Configuration" },
    { page: "updates", label: "Updates" },
  ];

  return pages.filter(showsFor(team));
}

export function ServerPageView({
  page,
  rest,
}: {
  readonly page: string;
  readonly rest: string;
}): ReactElement {
  switch (page) {
    case "people":
      return <PeoplePage />;
    case "plugins":
      return <PluginsPage />;
    case "configuration":
      return <ConfigurationPage />;
    case "updates":
      return <UpdatesPage />;
    case "private-hosts":
      return <PrivateHostsPage />;
    case "integrations":
      return (
        <IntegrationsPage
          tab={rest}
          tabHref={(tab) => href("settings", { page, rest: tab })}
        />
      );
  }

  const part = enabledPlugins().find(
    ({ plugin, settings }) => plugin.id === page && settings !== undefined,
  );

  return (
    <Page>
      {part && (
        <PluginBoundary name={page}>
          <PluginSettings key={page} part={part} />
        </PluginBoundary>
      )}
    </Page>
  );
}
