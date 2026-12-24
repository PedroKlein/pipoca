import { setupPicksOf } from "@pipoca/protocol";
import { Page, Segmented, Tabs } from "@pipoca/ui";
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

  const content = exporting ? (
    <ExportSetup key={code} team={team} asked={asked} />
  ) : (
    <ImportSetup
      key={code}
      team={team}
      withItems
      asked={asked}
      onImported={([first]) => {
        navigate(scopedHref(team, "profiles", first?.id));
      }}
    />
  );

  // Team setup has tabs of its own above, so this one is a switch.
  if (team) {
    return (
      <Page>
        <div className="flex flex-wrap items-start justify-between gap-x-10 gap-y-4 pb-6">
          <p className="min-w-0 flex-1 basis-80 text-ui text-fg-dim">
            {exporting
              ? "What goes out from here is the team’s. To share what is yours, export it in your own Settings."
              : "What you bring in here belongs to the team. To try a setup alone first, import it in your own Settings."}
          </p>
          <Segmented
            label="Import or export"
            options={[
              { value: "import", label: "Import" },
              { value: "export", label: "Export" },
            ]}
            value={exporting ? "export" : "import"}
            onChange={(value) => {
              navigate(
                scopedHref(true, "import", value === "export" ? value : ""),
              );
            }}
          />
        </div>
        {content}
      </Page>
    );
  }

  return (
    <Page
      title="Import and export"
      description="Take what someone else made for Pipoca, or put what you made in a repository."
    >
      <Tabs
        label="Import and export"
        value={exporting ? "export" : "import"}
        tabs={[
          {
            value: "import",
            label: "Import",
            href: scopedHref(false, "import"),
          },
          {
            value: "export",
            label: "Export",
            href: scopedHref(false, "import", "export"),
          },
        ]}
      />
      <div className={exporting ? undefined : "mt-9"}>{content}</div>
    </Page>
  );
}
