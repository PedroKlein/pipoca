import { setupPicksOf } from "@pipoca/protocol";
import { Page, Tabs } from "@pipoca/ui";
import type { ReactElement } from "react";
import { navigate, scopedHref } from "../../router";
import { ExportSetup } from "./export";
import { ImportSetup } from "./import";

// Taking setups in and out, for a person or the team (ADR 0091).
export function SetupsPage({
  tab,
  team = false,
}: {
  readonly tab: string;
  readonly team?: boolean;
}): ReactElement {
  const [part, code = ""] = tab.split("/");
  const exporting = part === "export";
  const asked = setupPicksOf(code);

  const content = (
    <>
      <Tabs
        label="Import and export"
        value={exporting ? "export" : "import"}
        tabs={[
          {
            value: "import",
            label: "Import",
            href: scopedHref(team, "import"),
          },
          {
            value: "export",
            label: "Export",
            href: scopedHref(team, "import", "export"),
          },
        ]}
      />
      {exporting ? (
        <ExportSetup key={code} team={team} asked={asked} />
      ) : (
        <div className="mt-9">
          {team && (
            <p className="mb-6 max-w-145 text-ui text-fg-dim">
              What you bring in here belongs to the team. To try a setup alone
              first, import it in your own Settings.
            </p>
          )}
          <ImportSetup
            key={code}
            team={team}
            withItems
            asked={asked}
            onImported={([first]) => {
              navigate(scopedHref(team, "profiles", first?.id));
            }}
          />
        </div>
      )}
    </>
  );

  return team ? (
    <Page>{content}</Page>
  ) : (
    <Page
      title="Import and export"
      description="Take what someone else made for Pipoca, or put what you made in a repository."
    >
      {content}
    </Page>
  );
}
