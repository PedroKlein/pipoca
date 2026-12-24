import {
  type ApiReply,
  hasExactVersion,
  packageRepository,
  packageVersion,
  type Profile,
  type RunsCode,
  type Setup,
  type SetupFile,
  type SetupProfile,
} from "@pipoca/protocol";
import {
  Avatar,
  Badge,
  Button,
  buttonClass,
  Card,
  Checkbox,
  cn,
  Dialog,
  DialogBody,
  EmptyState,
  ErrorText,
  FileButton,
  initialsOf,
  Page,
  raisedCardClass,
  Row,
  Rows,
  Section,
  TextInput,
} from "@pipoca/ui";
import { type ReactElement, useState } from "react";
import { request } from "../../data/client";
import { useAction } from "../../data/hooks";
import { href, navigate, scopedHref } from "../../router";
import { renderMarkdown } from "../../session/chat/render-markdown";
import { holds } from "../../setup/pi-setup";
import { pickedOf } from "../../setup/profile-import";
import { repositoryName, SetupPlugins } from "./plugins";
import { NothingListed } from "../profiles/nothing-listed";
import { nameOf } from "../profiles/packages";

interface Looked {
  readonly url: string;
  // What to call it: a repository's owner and name, or a file's name.
  readonly name: string;
  readonly setup: Setup;
  // What each Profile holds in a few words, by its path.
  readonly summaries: ReadonlyMap<string, string>;
}

interface Reading {
  readonly title: string;
  readonly files?: readonly SetupFile[];
  readonly markdown?: string;
}

export function ImportPage({
  team = false,
}: {
  readonly team?: boolean;
}): ReactElement {
  const review = (
    <ImportSetup
      team={team}
      onImported={([first]) => {
        navigate(scopedHref(team, "profiles", first?.id));
      }}
    />
  );

  return team ? (
    <Page>
      <p className="mb-6 max-w-145 text-ui text-fg-dim">
        What you bring in here belongs to the team. To try a setup alone first,
        import it in your own Settings.
      </p>
      {review}
    </Page>
  ) : (
    <Page
      title="Import"
      description="Take what someone else made for Pipoca, from a repository or a file."
    >
      {review}
    </Page>
  );
}

// Looks inside a setup and brings what the person picks, after showing them
// every file and all the code in it (ADR 0091).
export function ImportSetup({
  team = false,
  onImported,
}: {
  readonly team?: boolean;
  // The Profiles made, with the picked ones first.
  readonly onImported: (made: readonly Profile[]) => void;
}): ReactElement {
  const [looked, setLooked] = useState<Looked>();

  const look = useAction(async (from: string | File) => {
    setLooked(undefined);

    const url =
      typeof from === "string"
        ? from
        : (
            await request("setups.uploads.create", {
              headers: { "content-type": "application/gzip" },
              body: from,
            })
          ).url;

    const setup = await request("setups.read", { query: { url } });

    setLooked({
      url,
      name: typeof from === "string" ? repositoryName(url) : from.name,
      setup,
      summaries: await summariesOf(setup),
    });
  });

  return (
    <>
      <form
        aria-label="Look inside a setup"
        onSubmit={(event) => {
          event.preventDefault();
          const given = new FormData(event.currentTarget).get("url");

          void look.run(typeof given === "string" ? given.trim() : "");
        }}
        className="flex flex-col gap-1.5"
      >
        <label
          htmlFor="setup-repository"
          className="text-label font-medium text-fg"
        >
          Repository
        </label>
        <span className="flex flex-wrap gap-2">
          <TextInput
            id="setup-repository"
            name="url"
            required
            placeholder="https://github.com/me/pipoca-setup"
            aria-describedby="setup-repository-hint"
            className="min-w-60 flex-1"
          />
          <Button type="submit" disabled={look.pending}>
            {look.pending ? "Looking…" : "Look inside"}
          </Button>
          <FileButton
            accept=".gz,.tgz,application/gzip"
            disabled={look.pending}
            onFiles={([file]) => {
              if (file) {
                void look.run(file);
              }
            }}
          >
            Choose a file
          </FileButton>
        </span>
        <span id="setup-repository-hint" className="text-caption text-fg-dim">
          Looking inside runs nothing. Private repositories open with the
          account you connected in{" "}
          <a
            href={href("settings", { page: "accounts" })}
            className="underline"
          >
            Accounts
          </a>
          .
        </span>
        <ErrorText size="caption">{look.error}</ErrorText>
      </form>
      {looked && (
        <Review
          key={`${looked.url} ${looked.setup.commit}`}
          looked={looked}
          team={team}
          onImported={(made) => {
            setLooked(undefined);
            onImported(made);
          }}
          onCancel={() => {
            setLooked(undefined);
          }}
        />
      )}
    </>
  );
}

function Review({
  looked: { url, name, setup, summaries },
  team,
  onImported,
  onCancel,
}: {
  readonly looked: Looked;
  readonly team: boolean;
  readonly onImported: (made: readonly Profile[]) => void;
  readonly onCancel: () => void;
}): ReactElement {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());

  const [versions, setVersions] = useState<Readonly<Record<string, string>>>(
    {},
  );

  const [reading, setReading] = useState<Reading>();

  const { profiles, plugins, commit, readme } = setup;
  const coming = withThoseUnder(profiles, picked);
  const intro = introOf(readme ?? "");

  const bring = useAction(async () => {
    onImported(
      await request("setups.import", {
        body: { url, commit, profiles: [...picked], team, versions },
      }),
    );
  });

  const toggle = (path: string): void => {
    const next = new Set(picked);

    if (!next.delete(path)) {
      next.add(path);
    }

    setPicked(next);
  };

  return (
    <>
      <Card
        padding="none"
        className="mt-6 flex flex-wrap items-center gap-4 p-5"
      >
        <Avatar name={name} square size="lg">
          {initialsOf(name)}
        </Avatar>
        <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
          <span className="text-prose font-medium break-words text-fg-strong">
            {name}
          </span>
          {intro !== "" && (
            <span className="text-label text-fg-dim">{intro}</span>
          )}
          <span className="font-mono text-mono-sm text-fg-dim">
            {versionRead(url, commit)}
          </span>
        </div>
        {readme !== null && (
          <Button
            onClick={() => {
              setReading({ title: "README.md", markdown: readme });
            }}
          >
            Read the README
          </Button>
        )}
      </Card>
      {profiles.length + plugins.length === 0 && (
        <div className="mt-6">
          <NothingListed found={setup.found} />
        </div>
      )}
      {profiles.length > 0 && (
        <Section
          title={team ? "Team Profiles" : "Profiles"}
          description={
            team
              ? "For team Sessions. People can copy one for their own."
              : "Each becomes a Profile of yours, ready to edit"
          }
        >
          <Rows label="Profiles in the setup">
            {profiles.map((profile) => (
              <ProfileRow
                key={profile.path}
                profile={profile}
                summary={summaries.get(profile.path) ?? ""}
                under={profiles.find(({ path }) => path === profile.buildsOn)}
                picked={picked.has(profile.path)}
                onPick={() => {
                  toggle(profile.path);
                }}
                onRead={() => {
                  setReading({ title: profile.name, files: profile.files });
                }}
              />
            ))}
          </Rows>
        </Section>
      )}
      {picked.size > 0 && (
        <>
          <WhatRuns
            team={team}
            profiles={coming}
            versions={versions}
            onVersion={(source, exact) => {
              setVersions({ ...versions, [source]: exact });
            }}
            onRead={(profile, path) => {
              setReading({
                title: path,
                files: profile.files.filter((file) => file.path === path),
              });
            }}
          />
          <div
            role="group"
            aria-label="Import what is picked"
            className={cn(
              "sticky bottom-4 mt-7 flex flex-wrap items-center gap-x-4 gap-y-3 p-5",
              raisedCardClass,
            )}
          >
            <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
              <span className="text-ui font-medium text-fg-strong">
                {picked.size} picked
                {coming.length > picked.size &&
                  `, and ${String(coming.length - picked.size)} they build on`}
              </span>
              <span className="text-label text-fg-dim">
                Skills and instructions tell Pi what to do, so read those too.
                Import only from people you trust.
              </span>
              <ErrorText size="caption">{bring.error}</ErrorText>
            </div>
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={bring.pending}
              onClick={() => void bring.run()}
            >
              {team ? "Import for the team" : "Import"}
            </Button>
          </div>
        </>
      )}
      {plugins.length > 0 && (
        <SetupPlugins
          plugins={plugins}
          url={url}
          commit={commit}
          onRead={(title, files) => {
            setReading({ title, files });
          }}
        />
      )}
      <Dialog
        open={reading !== undefined}
        onClose={() => {
          setReading(undefined);
        }}
        title={reading?.title}
        size="lg"
      >
        <DialogBody>
          {reading?.markdown !== undefined && (
            <div
              className="prose"
              // Markdown output escapes raw HTML and unsafe links.
              dangerouslySetInnerHTML={{
                __html: renderMarkdown(reading.markdown),
              }}
            />
          )}
          {reading?.files && <Files files={reading.files} />}
        </DialogBody>
      </Dialog>
    </>
  );
}

function ProfileRow({
  profile: { name, runs, problem },
  summary,
  under,
  picked,
  onPick,
  onRead,
}: {
  readonly profile: SetupProfile;
  readonly summary: string;
  readonly under: SetupProfile | undefined;
  readonly picked: boolean;
  readonly onPick: () => void;
  readonly onRead: () => void;
}): ReactElement {
  return (
    <Row
      title={
        <Checkbox
          checked={picked}
          disabled={problem !== null}
          onChange={onPick}
          label={
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {name}
              {runs.some(({ kind }) => kind !== "unseen") && (
                <Badge state="waiting">Runs code in Sessions</Badge>
              )}
            </span>
          }
        />
      }
      description={
        <span className="block pl-6.5">
          {problem === null ? summary : `Can’t be imported: ${problem}`}
          {under && `. Builds on ${under.name}, which comes with it`}
        </span>
      }
    >
      <Button
        variant="ghost"
        aria-label={`See files of ${name}`}
        onClick={onRead}
      >
        See files
      </Button>
    </Row>
  );
}

function WhatRuns({
  team,
  profiles,
  versions,
  onVersion,
  onRead,
}: {
  readonly team: boolean;
  readonly profiles: readonly SetupProfile[];
  readonly versions: Readonly<Record<string, string>>;
  readonly onVersion: (source: string, exact: string) => void;
  readonly onRead: (profile: SetupProfile, path: string) => void;
}): ReactElement {
  const rows = profiles.flatMap((profile) =>
    profile.runs.map((run) => ({ profile, run })),
  );

  return (
    <Section
      title={`What would run in ${team ? "team" : "your"} Sessions`}
      description="From what is picked"
    >
      {rows.length === 0 ? (
        <EmptyState>Nothing here runs code by itself.</EmptyState>
      ) : (
        <Rows label="What would run">
          {rows.map(({ profile, run }) => (
            <RunRow
              key={[profile.path, run.path, run.name, run.what].join(" ")}
              run={run}
              profile={profile.name}
              exact={
                run.unpinned === undefined ? undefined : versions[run.unpinned]
              }
              onVersion={onVersion}
              onRead={() => {
                onRead(profile, run.path);
              }}
            />
          ))}
        </Rows>
      )}
    </Section>
  );
}

function RunRow({
  run,
  profile,
  exact,
  onVersion,
  onRead,
}: {
  readonly run: RunsCode;
  readonly profile: string;
  // The version the person set for it.
  readonly exact: string | undefined;
  readonly onVersion: (source: string, exact: string) => void;
  readonly onRead: () => void;
}): ReactElement {
  const { unpinned } = run;
  const loose = unpinned !== undefined && exact === undefined;
  const { title, description, page } = shownRun(run, profile, exact);

  const pin = useAction(async (source: string) => {
    const found: ApiReply<"packages.versions"> = await request(
      "packages.versions",
      { query: { source } },
    );

    if (found.exact === null) {
      throw new Error("Pipoca couldn’t find which version it installs now.");
    }

    onVersion(source, found.exact);
  });

  return (
    <Row
      title={
        <>
          <span className="min-w-0 break-words">{title}</span>
          {loose && <Badge state="waiting">No version</Badge>}
        </>
      }
      description={
        <>
          {description}
          <ErrorText size="caption">{pin.error}</ErrorText>
        </>
      }
    >
      {page !== undefined && (
        <a
          href={page}
          target="_blank"
          rel="noreferrer"
          className={buttonClass({ variant: "ghost" })}
        >
          {page.startsWith(npm) ? "Open on npm" : "Open the repository"}
        </a>
      )}
      {page === undefined && !loose && (
        <Button
          variant="ghost"
          aria-label={`Read ${run.path}`}
          onClick={onRead}
        >
          Read
        </Button>
      )}
      {loose && (
        <Button disabled={pin.pending} onClick={() => void pin.run(unpinned)}>
          Set a version
        </Button>
      )}
    </Row>
  );
}

function Files({
  files,
}: {
  readonly files: readonly SetupFile[];
}): ReactElement {
  return (
    <div className="flex flex-col gap-3">
      {files.map(({ path, text }) => (
        <details
          key={path}
          open={files.length === 1}
          className="rounded-lg border border-line bg-bg"
        >
          <summary className="cursor-pointer px-4 py-2.5 font-mono text-mono-sm text-fg">
            {path}
          </summary>
          <pre className="border-t border-line px-4 py-3 font-mono text-mono-sm break-words whitespace-pre-wrap text-fg">
            {text}
          </pre>
        </details>
      ))}
    </div>
  );
}

const npm = "https://www.npmjs.com/package/";

function shownRun(
  { kind, path, name = "", what = "", unpinned }: RunsCode,
  profile: string,
  exact: string | undefined,
): {
  readonly title: string;
  readonly description: ReactElement | string;
  readonly page?: string | undefined;
} {
  switch (kind) {
    case "package": {
      const source = exact ?? what;
      const { kind: from, unversioned, version = "" } = packageVersion(source);
      const short = from === "git" ? version.slice(0, 7) : version;

      return {
        title: `${nameOf(source)}${hasExactVersion(source) ? ` ${short}` : ""}`,
        description:
          from === "folder"
            ? `Package from a folder, in ${profile}`
            : `Package from ${from}, in ${profile}${hasExactVersion(source) ? "" : ". Import keeps the version that installs now"}`,
        page:
          from === "npm"
            ? `${npm}${unversioned.slice("npm:".length)}`
            : packageRepository(source),
      };
    }

    case "server": {
      return {
        title: `${name}${exact === undefined ? "" : ` ${packageVersion(exact).version ?? ""}`}`,
        description: (
          <>
            MCP server in {profile}. Runs{" "}
            <code className="font-mono text-mono-sm break-words">{what}</code>
            {unpinned !== undefined &&
              exact === undefined &&
              ", which fetches the newest version each time"}
          </>
        ),
      };
    }

    case "command":
      return {
        title: path,
        description: (
          <>
            Setting in {profile}. Runs{" "}
            <code className="font-mono text-mono-sm break-words">{what}</code>
          </>
        ),
      };
    case "extension":
      return {
        title: what === "" ? path : what,
        description: `Extension in ${profile}`,
      };
    case "script":
      return { title: path, description: `Script in ${profile}` };
    case "unseen":
      return {
        title: path,
        description: `A file in ${profile} that Pipoca can’t show, such as an image`,
      };
  }
}

// The picked Profiles and all those under them, which come too.
function withThoseUnder(
  profiles: readonly SetupProfile[],
  picked: ReadonlySet<string>,
): readonly SetupProfile[] {
  const coming = new Set<string>();

  const add = (path: string | null): void => {
    if (path !== null && !coming.has(path)) {
      coming.add(path);

      add(profiles.find((each) => each.path === path)?.buildsOn ?? null);
    }
  };

  for (const path of picked) {
    add(path);
  }

  return profiles.filter(({ path }) => coming.has(path));
}

async function summariesOf({
  profiles,
}: Setup): Promise<ReadonlyMap<string, string>> {
  return new Map(
    await Promise.all(
      profiles.map(
        async ({ path, files }) =>
          [
            path,
            holds(
              await pickedOf(
                files.map((file) => [
                  file.path,
                  new File([file.text], file.path),
                ]),
              ),
            ),
          ] as const,
      ),
    ),
  );
}

function versionRead(url: string, commit: string): string {
  const [, ref] = url.split("#");
  const short = commit.slice(0, 7);

  if (url.startsWith("upload:")) {
    return `SHA-256 ${commit.slice(0, 12)}`;
  }

  return ref === undefined ? `at ${short}` : `${ref} at ${short}`;
}

// The first plain line of a README.
function introOf(readme: string): string {
  const line = readme
    .split("\n")
    .map((each) => each.trim())
    .find((each) => /^[\p{L}\p{N}"'*_]/u.test(each));

  return (line ?? "").replace(/[*_`]/g, "").slice(0, 200);
}
