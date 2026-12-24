import type { RunsAs, ServerUpdate } from "@pipoca/protocol";
import {
  Button,
  Card,
  Checkbox,
  Command,
  Dialog,
  DialogBody,
  DialogFoot,
  ErrorText,
  Notice,
  Page,
  plural,
  Section,
} from "@pipoca/ui";
import { type ReactElement, type ReactNode, useState } from "react";
import { request } from "../../data/client";
import { useAction, useQuery } from "../../data/hooks";
import { renderMarkdown } from "../../session/chat/render-markdown";
import { acrossRestart } from "../restarted";

// The newer releases of Pipoca, and how this server gets one (ADR 0092).
export function UpdatesPage(): ReactElement {
  const { data: update, error } = useQuery("server.update");

  const check = useAction(async () => request("server.update.check"));
  const [asking, setAsking] = useState<ServerUpdate>();

  // How many Sessions run is as of now, not of when the page opened.
  const ask = useAction(async () => {
    setAsking(await request("server.update"));
  });

  const newest = update?.newer[0];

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
            {update.installs && newest !== undefined && (
              <Button
                variant="primary"
                disabled={ask.pending}
                onClick={() => void ask.run()}
              >
                Update
              </Button>
            )}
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
          <ErrorText size="caption">{ask.error}</ErrorText>
          {!update.installs && newest !== undefined && (
            <HowTo runsAs={update.runsAs} version={newest.version} />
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
      {asking && (
        <Install
          update={asking}
          onClose={() => {
            setAsking(undefined);
          }}
        />
      )}
    </Page>
  );
}

function Install({
  update: { version: running, newer, needsSteps, running: sessions },
  onClose,
}: {
  readonly update: ServerUpdate;
  readonly onClose: () => void;
}): ReactElement | null {
  const [stepsDone, setStepsDone] = useState(false);
  const [restarting, setRestarting] = useState(false);

  const install = useAction(async (version: string) =>
    acrossRestart(
      async () =>
        request("server.update.install", { body: { version, stepsDone } }),
      () => {
        setRestarting(true);
      },
    ),
  );

  const [newest] = newer;

  if (newest === undefined) {
    return null;
  }

  return (
    <Dialog
      open
      onClose={install.pending ? () => undefined : onClose}
      title={`Update to ${newest.version}?`}
      description={`Pipoca downloads it, checks its signature, backs up the database and the config folder, and restarts. This server runs ${running}.`}
    >
      <DialogBody>
        <p className="text-ui text-fg">
          {sessions === 0
            ? "No Session is running on the server."
            : `${plural(sessions, "Session is", "Sessions are")} running on the server. The restart cuts ${sessions === 1 ? "it" : "them"} off, and ${sessions === 1 ? "it picks" : "they pick"} up from the transcript.`}
        </p>
        <p className="mt-2 text-label text-fg-dim">
          To go back, run{" "}
          <span className="font-mono">pipoca service rollback</span> on the
          server’s machine. What happened since the update is lost then.
        </p>
        {needsSteps && (
          <div className="mt-4">
            <Checkbox
              label="I read what is new and did what it asks for"
              checked={stepsDone}
              onChange={(event) => {
                setStepsDone(event.target.checked);
              }}
            />
          </div>
        )}
        <ErrorText size="caption">{install.error}</ErrorText>
      </DialogBody>
      <DialogFoot>
        <Button variant="ghost" disabled={install.pending} onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={install.pending || (needsSteps && !stepsDone)}
          onClick={() => void install.run(newest.version)}
        >
          {buttonOf(install.pending, restarting)}
        </Button>
      </DialogFoot>
    </Dialog>
  );
}

function buttonOf(pending: boolean, restarting: boolean): string {
  if (restarting) {
    return "Restarting…";
  }

  return pending ? "Installing…" : "Update";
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
