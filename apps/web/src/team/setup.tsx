import { Page, Tabs } from "@pipoca/ui";
import type { ReactElement, ReactNode } from "react";
import { EnvironmentsPage } from "../settings/environments/environments";
import { PluginBoundary } from "../plugin-boundary";
import { enabledPlugins } from "../plugins";
import { SetupsPage } from "../settings/setups/setups";
import { ProfilesPage } from "../settings/profiles/profiles";
import { href } from "../router";
import { HubLayout, TeamNaming, TeamPlugins } from "./setup-parts";

interface Entry {
  readonly section: string;
  readonly rest?: string;
  readonly label: string;
}

function screens() {
  return enabledPlugins().flatMap(({ plugin: { id }, pages }) =>
    (pages ?? []).flatMap((page) =>
      page.area === "setup"
        ? [
            {
              label: page.label,
              group: page.group ?? "runs-on",
              Page: page.Page,
              section: "plugin",
              rest: `${id}/${page.path}`,
              plugin: id,
            },
          ]
        : [],
    ),
  );
}

// What team work runs on and its rules, which only admins change, as tabs
// inside the team workspace (ADRs 0064 and 0067).
export function TeamSetup({
  section: given,
  rest,
}: {
  readonly section: string;
  readonly rest: string;
}): ReactElement {
  const plugins = screens();
  const section = given === "" ? "profiles" : given;

  const entries: readonly Entry[] = [
    { section: "profiles", label: "Profiles" },
    { section: "environments", label: "Environments" },
    ...plugins.filter(({ group }) => group === "runs-on"),
    { section: "plugins", label: "Plugins" },
    { section: "import", label: "Import and export" },
    ...plugins.filter(({ group }) => group === "rules"),
    { section: "layout", label: "Hub layout" },
    { section: "name", label: "Name" },
  ];

  const content = (): ReactNode => {
    switch (section) {
      case "environments":
        return <EnvironmentsPage team selected={rest} />;
      case "import":
        return <SetupsPage team tab={rest} />;
      case "plugins":
        return <TeamPlugins />;
      case "layout":
        return <HubLayout />;
      case "name":
        return <TeamNaming />;
      case "profiles":
        return <ProfilesPage team selected={rest} />;
    }

    const screen = plugins.find((each) => each.rest === rest);

    return (
      screen !== undefined && (
        <PluginBoundary name={screen.plugin}>
          <screen.Page path="" />
        </PluginBoundary>
      )
    );
  };

  const current = entries.find(
    (entry) =>
      entry.section === section &&
      (entry.rest === undefined ||
        rest === entry.rest ||
        rest.startsWith(`${entry.rest}/`)),
  );

  const key = (entry: Entry): string =>
    entry.rest === undefined ? entry.section : `${entry.section}/${entry.rest}`;

  return (
    <Page>
      <Tabs
        label="Team setup"
        value={current && key(current)}
        tabs={entries.map((entry) => ({
          value: key(entry),
          label: entry.label,
          href: href("teamSetup", {
            section: entry.section,
            rest: entry.rest ?? "",
          }),
        }))}
      />
      <div className="mt-10">{content()}</div>
      <p className="mt-10 text-label text-fg-dim">
        What personal and team work share is in{" "}
        <a
          href={href("settings", { page: "people" })}
          className="text-fg underline"
        >
          People and server settings
        </a>
        .
      </p>
    </Page>
  );
}
