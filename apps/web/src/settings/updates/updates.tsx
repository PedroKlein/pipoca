import type { RunsAs, ServerUpdate } from "@pipoca/protocol";
import {
  Button,
  Card,
  Command,
  ErrorText,
  Notice,
  Page,
  Section,
} from "@pipoca/ui";
import type { ReactElement, ReactNode } from "react";
import { request } from "../../data/client";
import { useAction, useQuery } from "../../data/hooks";
import { renderMarkdown } from "../../session/chat/render-markdown";

// The newer releases of Pipoca, and how this server gets one (ADR 0092).
export function UpdatesPage(): ReactElement {
  const { data: update, error } = useQuery("server.update");

  const check = useAction(async () => request("server.update.check"));

  return (
    <Page
      title="Updates"
      description="New versions of Pipoca for this server. They bring new versions of Pi too."
    >
      <ErrorText>{error}</ErrorText>
      {update && (
        <>
          <Card
            padding="none"
            className="flex flex-wrap items-center gap-4 p-5"
          >
            <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
              <span className="text-prose font-medium text-fg-strong">
                {headlineOf(update)}
              </span>
              <span className="text-label text-fg-dim">
                {checkedOf(update)}
              </span>
            </div>
            {update.checks && (
              <Button disabled={check.pending} onClick={() => void check.run()}>
                {check.pending ? "Checking…" : "Check now"}
              </Button>
            )}
          </Card>
          <ErrorText size="caption">
            {check.error ??
              (update.error !== null &&
                `Pipoca couldn’t look for a new release: ${update.error}`)}
          </ErrorText>
          {update.newer[0] !== undefined && (
            <HowTo runsAs={update.runsAs} version={update.newer[0].version} />
          )}
          {update.needsSteps && (
            <div className="mt-6">
              <Notice>
                One of these can ask for more than an update. Read what is new
                before you start.
              </Notice>
            </div>
          )}
          {update.newer.map(({ version, notes, url, publishedAt }) => (
            <Section
              key={version}
              title={`What is new in ${version}`}
              description={
                publishedAt !== null &&
                new Date(publishedAt).toLocaleDateString([], {
                  dateStyle: "long",
                })
              }
            >
              <Card>
                {notes === "" ? (
                  <a href={url} className="underline">
                    Read about it on GitHub
                  </a>
                ) : (
                  <div
                    className="prose"
                    dangerouslySetInnerHTML={{ __html: renderMarkdown(notes) }}
                  />
                )}
              </Card>
            </Section>
          ))}
        </>
      )}
    </Page>
  );
}

function headlineOf({ version, newer: [newest] }: ServerUpdate): string {
  return newest === undefined
    ? `This server runs Pipoca ${version}`
    : `Pipoca ${newest.version} is out. This server runs ${version}`;
}

function checkedOf({ checks, checkedAt, newer }: ServerUpdate): string {
  if (!checks) {
    return "It doesn’t look for new releases: server.checkForUpdates is off in the config file.";
  }

  if (checkedAt === null) {
    return "It hasn’t reached GitHub to look for new releases yet.";
  }

  const when = new Date(checkedAt).toLocaleString([], {
    dateStyle: "medium",
    timeStyle: "short",
  });

  return `${newer.length === 0 ? "The newest version, checked" : "Checked"} ${when}. It looks once a day.`;
}

const ways: Readonly<
  Record<RunsAs, (version: string) => readonly [ReactNode, string?]>
> = {
  app: () => ["The desktop app updates this server with itself."],
  service: () => [
    "Run this on the server’s machine, then restart the service.",
    "curl -fsSL https://pipoca.dev/install.sh | sh",
  ],
  homebrew: () => [
    "Homebrew installed this Pipoca. Run this on the server’s machine, then start the server again.",
    "brew upgrade pipoca",
  ],
  container: (version) => [
    `This server runs in a container. Deploy the image of ${version}, such as with helm upgrade.`,
  ],
  command: () => [
    "Run this on the server’s machine, then start the server again.",
    "curl -fsSL https://pipoca.dev/install.sh | sh",
  ],
};

function HowTo({
  runsAs,
  version,
}: {
  readonly runsAs: RunsAs;
  readonly version: string;
}): ReactElement {
  const [text, command] = ways[runsAs](version);

  return (
    <Section title="How to update">
      <p className="mb-3 text-label text-fg-dim">
        {text} The restart cuts off running Sessions, which pick up from their
        transcript.
      </p>
      {command !== undefined && (
        <Command label="Command to update">{command}</Command>
      )}
    </Section>
  );
}
