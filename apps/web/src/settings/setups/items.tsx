import type {
  Profile,
  SetupFile,
  SetupItem,
  SetupProfile,
} from "@pipoca/protocol";
import { Badge, Button, Row, Rows, Section } from "@pipoca/ui";
import type { ReactElement } from "react";
import { useQuery } from "../../data/hooks";
import { setUpWith } from "../../plugins";

const listed = new Intl.ListFormat("en");

// What people made in plugins, a section for each plugin. Set up opens the
// plugin's own form, and nothing exists until the person saves it (ADR 0091).
export function SetupItems({
  items,
  profiles,
  brought,
  url,
  team,
  onLeave,
  onRead,
}: {
  readonly items: readonly SetupItem[];
  readonly profiles: readonly SetupProfile[];
  // The Profiles imported on this page, by their paths in the setup.
  readonly brought: ReadonlyMap<string, Profile>;
  readonly url: string;
  readonly team: boolean;
  // Called before a form takes the person to another page.
  readonly onLeave: () => void;
  readonly onRead: (title: string, files: readonly SetupFile[]) => void;
}): ReactElement {
  const plugins = useQuery("plugins.list").data ?? [];

  const theirs =
    useQuery("profiles.list", { query: { scope: team ? "team" : "mine" } })
      .data ?? [];

  const profileAt = (path: string): string | undefined =>
    (
      brought.get(path) ??
      theirs.find(({ source }) => source?.url === url && source.path === path)
    )?.id;

  return (
    <>
      {[...new Set(items.map(({ plugin }) => plugin))].map((id) => {
        const title = plugins.find((each) => each.id === id)?.title ?? id;
        const setUp = setUpWith(id, team);

        return (
          <Section
            key={id}
            title={team ? `Team ${title.toLowerCase()}` : title}
            description={
              setUp === undefined
                ? `They need the ${title} plugin, which isn’t on here${team ? " for team work" : ""}`
                : "Set up opens the usual form, filled in"
            }
          >
            <Rows label={`${title} in the setup`}>
              {items
                .filter(({ plugin }) => plugin === id)
                .map((item) => (
                  <ItemRow
                    key={item.path}
                    item={item}
                    profiles={profiles.filter(
                      ({ path }) =>
                        item.found?.profiles.includes(path) === true,
                    )}
                    without={(item.found?.profiles ?? []).filter(
                      (path) => profileAt(path) === undefined,
                    )}
                    onSetUp={
                      setUp &&
                      (() => {
                        onLeave();
                        setUp(item.found?.value, { team, profile: profileAt });
                      })
                    }
                    onRead={() => {
                      onRead(item.name, item.files);
                    }}
                  />
                ))}
            </Rows>
          </Section>
        );
      })}
    </>
  );
}

function ItemRow({
  item: { name, files, found, problem },
  profiles,
  without,
  onSetUp,
  onRead,
}: {
  readonly item: SetupItem;
  // The Profiles of the setup it names, and the paths of those not here yet.
  readonly profiles: readonly SetupProfile[];
  readonly without: readonly string[];
  readonly onSetUp: (() => void) | undefined;
  readonly onRead: () => void;
}): ReactElement {
  const see = `See file${files.length === 1 ? "" : "s"}`;
  const missing = profiles.filter(({ path }) => without.includes(path));

  const unlisted = (found?.profiles ?? []).filter(
    (named) =>
      without.includes(named) && !profiles.some(({ path }) => path === named),
  );

  const sentences = [
    problem !== null && `Can’t be set up: ${problem}`,
    found !== null &&
      [
        found.summary,
        profiles.length > 0 &&
          `with ${listed.format(profiles.map((each) => each.name))}`,
      ]
        .filter((part) => part !== false)
        .join(", "),
    found !== null && found.also.length > 0 && `Also: ${found.also.join("; ")}`,
    found !== null &&
      found.missing.length > 0 &&
      `You choose ${listed.format(found.missing)}`,
    missing.length > 0 &&
      onSetUp !== undefined &&
      `Import ${listed.format(missing.map((each) => each.name))} first, or choose another Profile in the form`,
    unlisted.length > 0 &&
      `It names a Profile the setup doesn’t have: ${listed.format(unlisted)}`,
  ].filter((part) => part !== false);

  return (
    <Row
      title={
        <>
          {name}
          {found !== null && found.runsCode && (
            <Badge state="waiting">Runs code</Badge>
          )}
        </>
      }
      description={sentences.map((sentence) => `${sentence}.`).join(" ")}
    >
      {files.length > 0 && (
        <Button
          variant="ghost"
          aria-label={`${see} of ${name}`}
          onClick={onRead}
        >
          {see}
        </Button>
      )}
      {found !== null && onSetUp !== undefined && (
        <Button aria-label={`Set up ${name}`} onClick={onSetUp}>
          Set up
        </Button>
      )}
    </Row>
  );
}
