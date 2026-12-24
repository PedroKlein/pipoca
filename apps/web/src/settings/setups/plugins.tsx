import type { PluginContents, SetupPlugin } from "@pipoca/protocol";
import {
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogFoot,
  ErrorText,
  Row,
  Rows,
  Section,
} from "@pipoca/ui";
import { type ReactElement, useState } from "react";
import { request } from "../../data/client";
import { useAction, useMe, useQuery } from "../../data/hooks";
import { href } from "../../router";
import { Files } from "./files";

// The Pipoca plugins a setup uses, which run with the server's own access, so
// an admin installs each and anyone can read them (ADR 0091).
export function SetupPlugins({
  plugins,
  url,
  commit,
}: {
  readonly plugins: readonly SetupPlugin[];
  readonly url: string;
  readonly commit: string;
}): ReactElement {
  const { admin } = useMe();
  const here = useQuery("plugins.list").data ?? [];

  return (
    <Section
      title="Pipoca plugins"
      description={
        admin
          ? "For everyone on this server"
          : "They change Pipoca for the whole server, so an admin installs them"
      }
    >
      <Rows label="Pipoca plugins in the setup">
        {plugins.map((plugin) => (
          <PluginRow
            key={`${plugin.url ?? ""} ${plugin.path ?? ""}`}
            plugin={plugin}
            from={
              plugin.url === null
                ? {
                    url,
                    commit,
                    ...(plugin.path !== null && { path: plugin.path }),
                  }
                : {
                    url: plugin.url,
                    ...(plugin.path !== null && { path: plugin.path }),
                  }
            }
            admin={admin}
            isHere={(id) => here.some((each) => each.id === id)}
          />
        ))}
      </Rows>
      {admin && (
        <p className="text-caption text-fg-dim">
          An installed plugin is off, and none of its code has run. You turn it
          on in{" "}
          <a href={href("settings", { page: "plugins" })} className="underline">
            Plugins
          </a>
          , which asks again and lists what it can use.
        </p>
      )}
    </Section>
  );
}

function PluginRow({
  plugin: { path, url, problem, ...listed },
  from,
  admin,
  isHere,
}: {
  readonly plugin: SetupPlugin;
  readonly from: {
    readonly url: string;
    readonly path?: string;
    readonly commit?: string;
  };
  readonly admin: boolean;
  readonly isHere: (id: string) => boolean;
}): ReactElement {
  // What was read of it, which an install takes exactly.
  const [read, setRead] = useState<PluginContents>();
  const [reading, setReading] = useState(false);
  const [copied, setCopied] = useState(false);

  const { id, description, parts } = read ?? listed;
  const name = id ?? path ?? repositoryName(from.url);
  const installed = id !== null && isHere(id);
  const installable = problem === null && !installed && admin;

  const action = useAction(async (work: () => Promise<void>) => work());

  const look = async (): Promise<void> => {
    setRead(read ?? (await request("setups.plugin", { query: { ...from } })));
    setReading(true);
  };

  const install = async (commit: string): Promise<void> => {
    setReading(false);
    await request("setups.plugin.install", { body: { ...from, commit } });
  };

  const copyNote = async (): Promise<void> => {
    await navigator.clipboard.writeText(noteFor(name, from));
    setCopied(true);
  };

  return (
    <Row
      title={
        <>
          {name}
          {installed && <Badge state="done">Installed</Badge>}
          {!installed &&
            (admin ? (
              <Badge state="waiting">Runs with full server access</Badge>
            ) : (
              <Badge state="offline">Needs an admin</Badge>
            ))}
        </>
      }
      description={
        <>
          {problem !== null && `Can’t be installed: ${problem}. `}
          {description !== "" && `${description.replace(/\.$/, "")}. `}
          {url !== null ? (
            <span className="font-mono text-mono-sm break-all">
              {[url, path].filter((part) => part !== null).join(", ")}
            </span>
          ) : (
            <>
              In this repository,{" "}
              <span className="font-mono text-mono-sm">{path}</span>.
            </>
          )}
          {parts.length > 0 && ` Has a ${partsOf(parts)}.`}
          <ErrorText size="caption">{action.error}</ErrorText>
        </>
      }
    >
      {problem === null && (
        <Button
          variant="ghost"
          aria-label={`See files of ${name}`}
          disabled={action.pending}
          onClick={() => void action.run(look)}
        >
          See files
        </Button>
      )}
      {installable && (
        <Button
          aria-label={`Install ${name}`}
          disabled={action.pending}
          onClick={() => void action.run(look)}
        >
          Install
        </Button>
      )}
      {problem === null && !installed && !admin && (
        <Button onClick={() => void action.run(copyNote)}>
          {copied ? "Copied" : "Copy a note for an admin"}
        </Button>
      )}
      <Dialog
        open={reading && read !== undefined}
        onClose={() => {
          setReading(false);
        }}
        title={name}
        description={
          installable &&
          "Everything an install brings. It stays off until you turn it on."
        }
        size="lg"
      >
        <DialogBody>
          {read !== undefined && read.unseen.length > 0 && (
            <p className="mb-3 text-label text-fg">
              Can’t be shown here, so check in the repository:{" "}
              <span className="font-mono text-mono-sm break-all">
                {read.unseen.join(", ")}
              </span>
            </p>
          )}
          <Files files={read?.files ?? []} />
        </DialogBody>
        {installable && read !== undefined && (
          <DialogFoot>
            <Button
              variant="primary"
              onClick={() => void action.run(async () => install(read.commit))}
            >
              Install
            </Button>
          </DialogFoot>
        )}
      </Dialog>
    </Row>
  );
}

function partsOf(parts: SetupPlugin["parts"]): string {
  const names = {
    web: "web part",
    server: "server part",
    session: "Session part",
  };

  return new Intl.ListFormat("en").format(parts.map((part) => names[part]));
}

function noteFor(
  name: string,
  {
    url,
    path,
    commit,
  }: {
    readonly url: string;
    readonly path?: string;
    readonly commit?: string;
  },
): string {
  const where = [
    path !== undefined && `folder ${path}`,
    commit !== undefined && `commit ${commit.slice(0, 7)}`,
  ].filter((each) => each !== false);

  return `Could you install the Pipoca plugin ${name}? It’s from ${url}${where.length > 0 ? ` (${where.join(", ")})` : ""}. Settings, Import and export shows its files before you install it.`;
}

// A repository's owner and name, from its URL.
export function repositoryName(url: string): string {
  return url
    .replace(/#.*$/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .split(/[/:]/)
    .slice(-2)
    .join("/");
}
