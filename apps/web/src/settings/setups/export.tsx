import {
  ApiError,
  type Exportable,
  type ExportReview,
  type SetupPicks,
} from "@pipoca/protocol";
import { useLayerNames } from "@pipoca/plugins/web";
import {
  Badge,
  Button,
  buttonClass,
  Checkbox,
  cn,
  Dialog,
  DialogBody,
  DialogFoot,
  EmptyState,
  ErrorText,
  Notice,
  plural,
  raisedCardClass,
  Row,
  Rows,
  Section,
  TextInput,
} from "@pipoca/ui";
import { type ReactElement, type ReactNode, useState } from "react";
import { request } from "../../data/client";
import { useAction, useLoad, useMe, useQuery } from "../../data/hooks";
import { saveFile } from "../../save-file";
import { href, scopedHref } from "../../router";
import { FileDiff } from "../file-diff";
import { type Layer, layerHashes } from "../profiles/layers";
import { Files } from "./files";
import { type LastExport, lastExport, rememberExport } from "./last-export";
import { repositoryName } from "./plugins";
import { summariesOf } from "./summaries";

// Every file an export would write, for one of its two ends.
interface Reviewing {
  readonly review: ExportReview;
  // Where it would go, or undefined for a download.
  readonly url?: string;
}

// Puts what a person, or the team, made in a repository or a file, after
// showing every file of it (ADR 0091).
export function ExportSetup({
  team,
  asked,
}: {
  readonly team: boolean;
  // What a link opens the page with picked, and where it would go.
  readonly asked: SetupPicks | undefined;
}): ReactElement {
  const layerNames = useLayerNames();

  const { data: listed, error } = useLoad(
    `exports-${String(team)}`,
    async () => {
      const found = await request("setups.exports", { query: { team } });

      return {
        found,
        summaries: await summariesOf(
          found.filter(({ kind }) => kind === "profile"),
        ),
      };
    },
    { topics: ["profiles", "plugins"] },
  );

  if (listed === undefined) {
    return <ErrorText>{error}</ErrorText>;
  }

  const found = listed.found.map((thing) => {
    const layer = layerOf(thing);

    return layer === undefined ? thing : { ...thing, name: layerNames[layer] };
  });

  return found.length === 0 ? (
    <EmptyState>
      {team
        ? "The team has nothing to export yet. Its Profiles, and what it makes in plugins, show here."
        : "You have nothing to export yet. Your Profiles, and what you make in plugins, show here."}
    </EmptyState>
  ) : (
    <Picking
      team={team}
      found={found}
      summaries={listed.summaries}
      asked={asked}
    />
  );
}

function Picking({
  team,
  found,
  summaries,
  asked,
}: {
  readonly team: boolean;
  readonly found: readonly Exportable[];
  readonly asked: SetupPicks | undefined;
  readonly summaries: ReadonlyMap<string, string>;
}): ReactElement {
  const { user, admin } = useMe();
  const owner = team ? `team.${user.id}` : user.id;
  const plugins = useQuery("plugins.list").data ?? [];

  const [last, setLast] = useState(() => {
    const kept = lastExport(owner);

    return asked === undefined
      ? kept
      : { ...kept, picks: asked.picks, url: asked.url ?? kept.url };
  });

  const [reading, setReading] = useState<Exportable>();
  const [reviewing, setReviewing] = useState<Reviewing>();
  const [done, setDone] = useState<string>();

  const { url } = last;

  const picks = found.flatMap(({ key }) =>
    last.picks.includes(key) ? [key] : [],
  );

  const change = (next: Partial<LastExport>): void => {
    const all = { ...last, ...next };

    setDone(undefined);
    setLast(all);

    // What a link picked is the person's own once they export it.
    if (asked === undefined) {
      rememberExport(owner, all);
    }
  };

  const toggle = (key: string): void => {
    change({
      picks: picks.includes(key)
        ? picks.filter((each) => each !== key)
        : [...picks, key],
    });
  };

  const checked = useLoad(
    `export-check-${String(team)}-${picks.join(" ")}`,
    async () => request("setups.exports.review", { body: { picks, team } }),
    { topics: ["profiles", "plugins"], enabled: picks.length > 0 },
  );

  const suspects = (checked.data?.suspects ?? []).filter(
    ({ hash }) => !last.notKeys.includes(hash),
  );

  const look = useAction(async (to?: string) => {
    setReviewing({
      review: await request("setups.exports.review", {
        body: { picks, team, ...(to !== undefined && { url: to }) },
      }),
      ...(to !== undefined && { url: to }),
    });
  });

  // What changed since they looked is there to look at again.
  const orLookAgain = async (
    to: string | undefined,
    work: Promise<void>,
  ): Promise<void> =>
    work.catch(async (reason: unknown) => {
      if (reason instanceof ApiError && reason.status === 409) {
        await look.run(to);
      }

      throw reason;
    });

  const send = async ({ review, url: to }: Reviewing): Promise<void> => {
    const { digest, repository } = review;
    const body = { picks, team, digest, notKeys: [...last.notKeys] };

    if (to === undefined) {
      saveFile(
        await (
          await request.response("setups.exports.download", { body })
        ).blob(),
        "pipoca-setup.tar.gz",
      );
    } else {
      const { commit } = await request("setups.exports.send", {
        body: { ...body, url: to, commit: repository?.commit ?? null },
      });

      setDone(`Exported to ${repositoryName(to)} at ${commit.slice(0, 7)}.`);
    }

    rememberExport(owner, last);
    setReviewing(undefined);
  };

  const finish = useAction(async (seen: Reviewing) =>
    orLookAgain(seen.url, send(seen)),
  );

  const read = useAction(async (thing: Exportable) => {
    if (thing.kind !== "plugin") {
      setReading(thing);

      return;
    }

    const { files } = await request("setups.exports.review", {
      body: { picks: [thing.key], team },
    });

    setReading({
      ...thing,
      files: files.filter(({ path }) => path !== "pipoca.json"),
    });
  });

  const nameOf = (key: string): string =>
    found.find((each) => each.key === key)?.name ?? "";

  const row = (thing: Exportable, description: ReactNode): ReactElement => (
    <PickRow
      key={thing.key}
      thing={thing}
      description={description}
      picked={picks.includes(thing.key)}
      missing={thing.uses.filter(
        ({ key }) => key !== null && !picks.includes(key),
      )}
      onPick={() => {
        toggle(thing.key);
      }}
      onAdd={(keys) => {
        change({ picks: [...picks, ...keys] });
      }}
      onRead={() => {
        void read.run(thing);
      }}
    />
  );

  const profiles = found.filter(({ kind }) => kind === "profile");
  const items = found.filter(({ kind }) => kind === "item");
  const own = found.filter(({ kind }) => kind === "plugin");

  const ready =
    picks.length > 0 && checked.data !== undefined && suspects.length === 0;

  return (
    <>
      {asked !== undefined && (
        <div className="mt-9">
          <Notice>
            A link picked these
            {asked.url !== undefined && (
              <>
                , to send to{" "}
                <span className="font-mono break-all">{asked.url}</span>
              </>
            )}
            . Check both before you export.
          </Notice>
        </div>
      )}
      {profiles.length > 0 && (
        <Section title={team ? "Team Profiles" : "Profiles"}>
          <Rows label="Profiles to export">
            {profiles.map((thing) =>
              row(thing, profileSays(thing, summaries.get(thing.key) ?? "")),
            )}
          </Rows>
        </Section>
      )}
      {[...new Set(items.map(({ plugin }) => plugin))].map((id) => {
        const title = plugins.find((each) => each.id === id)?.title ?? id ?? "";

        return (
          <Section
            key={id}
            title={team ? `Team ${title.toLowerCase()}` : title}
          >
            <Rows label={`${title} to export`}>
              {items
                .filter(({ plugin }) => plugin === id)
                .map((thing) => row(thing, thing.without))}
            </Rows>
          </Section>
        );
      })}
      {admin && own.length > 0 && (
        <Section
          title="Pipoca plugins"
          description="You see these because you are an admin"
        >
          <Rows label="Pipoca plugins to export">
            {own.map((thing) =>
              row(
                thing,
                thing.address === null ? (
                  "Written on this server. Goes in as files, without its settings."
                ) : (
                  <Address url={thing.address} />
                ),
              ),
            )}
          </Rows>
        </Section>
      )}
      {checked.data !== undefined &&
        picks.length > 0 &&
        checked.data.replaced.length + checked.data.suspects.length > 0 && (
          <Section
            title="Look at these first"
            description="Pipoca checks what you picked before anything leaves the server"
          >
            <Rows label="Look at these first">
              {checked.data.replaced.map(({ key, path, server, as }) => (
                <Row
                  key={`${key} ${as}`}
                  title={
                    <>
                      A {path === "mcp.json" ? "token" : "key"} in {path}
                      <Badge state="done">Replaced</Badge>
                    </>
                  }
                  description={
                    <>
                      {nameOf(key)}
                      {server !== null && (
                        <>
                          , server <Code>{server}</Code>
                        </>
                      )}
                      . It will be written as <Code>{`\${${as}}`}</Code>.
                    </>
                  }
                />
              ))}
              {checked.data.suspects.map(({ key, path, line, hash }) => (
                <Row
                  key={`${key} ${path} ${String(line)} ${hash}`}
                  title={
                    <>
                      Something that looks like a key
                      {last.notKeys.includes(hash) ? (
                        <Badge state="offline">Not a key</Badge>
                      ) : (
                        <Badge state="failed">Blocks the export</Badge>
                      )}
                    </>
                  }
                  description={
                    <>
                      {nameOf(key)}, <Code>{path}</Code>, line {line}
                    </>
                  }
                >
                  <OpenFile
                    team={team}
                    thing={found.find((each) => each.key === key)}
                    onRead={(thing) => void read.run(thing)}
                  />
                  {last.notKeys.includes(hash) ? (
                    <Button
                      onClick={() => {
                        change({
                          notKeys: last.notKeys.filter((each) => each !== hash),
                        });
                      }}
                    >
                      Undo
                    </Button>
                  ) : (
                    <Button
                      onClick={() => {
                        change({ notKeys: [...last.notKeys, hash] });
                      }}
                    >
                      Not a key
                    </Button>
                  )}
                </Row>
              ))}
            </Rows>
          </Section>
        )}
      <Repository
        url={url}
        onChange={(next) => {
          change({ url: next });
        }}
      />
      <p className="mt-6 text-caption text-fg-dim">
        Server settings, keys, accounts, people, machines, Sessions and files
        are never exported.
      </p>
      <div
        role="group"
        aria-label="Export what is picked"
        className={cn(
          "sticky bottom-4 mt-7 flex flex-wrap items-center gap-x-4 gap-y-3 p-5",
          raisedCardClass,
        )}
      >
        <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
          <span role="status" className="text-ui font-medium text-fg-strong">
            {done ?? standing(picks.length, suspects.length)}
          </span>
          <span className="text-label text-fg-dim">
            {suspects.length > 0
              ? "Then you see every file before it is written."
              : "You see every file before it is written."}
          </span>
          <ErrorText size="caption">
            {look.error ??
              read.error ??
              (picks.length > 0 ? checked.error : undefined)}
          </ErrorText>
        </div>
        <Button
          disabled={!ready || look.pending}
          onClick={() => void look.run()}
        >
          Download
        </Button>
        <Button
          variant="primary"
          disabled={!ready || look.pending || url === ""}
          onClick={() => void look.run(url)}
        >
          Review and export
        </Button>
      </div>
      <Dialog
        open={reading !== undefined}
        onClose={() => {
          setReading(undefined);
        }}
        title={reading?.name}
        size="lg"
      >
        <DialogBody>
          <Files files={reading?.files ?? []} />
        </DialogBody>
      </Dialog>
      {reviewing && (
        <ReviewDialog
          reviewing={reviewing}
          pending={finish.pending}
          error={finish.error}
          onClose={() => {
            finish.clear();
            setReviewing(undefined);
          }}
          onFinish={() => void finish.run(reviewing)}
        />
      )}
    </>
  );
}

function PickRow({
  thing: { kind, name, address, uses, files },
  description,
  picked,
  missing,
  onPick,
  onAdd,
  onRead,
}: {
  readonly thing: Exportable;
  readonly description: ReactNode;
  readonly picked: boolean;
  // The Profiles it uses that could come and aren't picked.
  readonly missing: Exportable["uses"];
  readonly onPick: () => void;
  readonly onAdd: (keys: readonly string[]) => void;
  readonly onRead: () => void;
}): ReactElement {
  const see = `See file${files.length === 1 ? "" : "s"}`;
  const readable = files.length > 0 || (kind === "plugin" && address === null);
  const elsewhere = uses.filter(({ key }) => key === null);
  const names = namesOf(missing);

  return (
    <Row
      title={<Checkbox checked={picked} onChange={onPick} label={name} />}
      description={
        <span className="block pl-6.5">
          {description}
          {elsewhere.length > 0 &&
            ` Uses ${namesOf(elsewhere)}, which you can’t export here.`}
          {picked &&
            missing.length > 0 &&
            ` Uses ${names}, which you haven’t picked.`}
        </span>
      }
    >
      {picked && missing.length > 0 && (
        <Button
          onClick={() => {
            onAdd(missing.flatMap(({ key }) => (key === null ? [] : [key])));
          }}
        >
          Add {names}
        </Button>
      )}
      {readable && (
        <Button
          variant="ghost"
          aria-label={`${see} of ${name}`}
          onClick={onRead}
        >
          {see}
        </Button>
      )}
    </Row>
  );
}

// Where someone can take a key out: the Profile's own files, or a look at it.
function OpenFile({
  team,
  thing,
  onRead,
}: {
  readonly team: boolean;
  readonly thing: Exportable | undefined;
  readonly onRead: (thing: Exportable) => void;
}): ReactElement | null {
  if (thing === undefined) {
    return null;
  }

  if (thing.kind !== "profile") {
    return (
      <Button
        onClick={() => {
          onRead(thing);
        }}
      >
        Open file
      </Button>
    );
  }

  const layer = layerOf(thing);

  return (
    <a
      href={
        layer === undefined
          ? scopedHref(
              team,
              "profiles",
              `${thing.key.slice("profiles/".length)}/files`,
            )
          : href("settings", {
              page: "profiles",
              rest: `${layerHashes[layer]}/files`,
            })
      }
      className={buttonClass({})}
    >
      Open file
    </a>
  );
}

function Repository({
  url,
  onChange,
}: {
  readonly url: string;
  readonly onChange: (url: string) => void;
}): ReactElement {
  const [typed, setTyped] = useState(url);

  const { data: readers, error } = useLoad(
    `export-readers-${url}`,
    async () => request("setups.exports.readers", { query: { url } }),
    { enabled: url !== "" },
  );

  return (
    <div className="mt-9 flex flex-col gap-1.5">
      <label
        htmlFor="export-repository"
        className="text-label font-medium text-fg"
      >
        Repository
      </label>
      <TextInput
        id="export-repository"
        value={typed}
        placeholder="https://github.com/me/my-pipoca"
        aria-describedby="export-repository-hint"
        onChange={(event) => {
          setTyped(event.target.value);
        }}
        onBlur={() => {
          const address = addressOf(typed.trim());

          setTyped(address);
          onChange(address);
        }}
      />
      <span id="export-repository-hint" className="text-caption text-fg-dim">
        A repository you already have, which can be empty.{" "}
        {readers?.anyoneCanRead === true && (
          <strong className="font-medium text-waiting">
            Anyone can read this one.{" "}
          </strong>
        )}
        {readers?.anyoneCanRead === false &&
          "Only people you gave access can read this one. "}
        {readers?.anyoneCanRead === null &&
          "Pipoca couldn’t tell who can read this one. "}
        Exporting here again adds a commit with what changed.
      </span>
      <ErrorText size="caption">{url === "" ? undefined : error}</ErrorText>
    </div>
  );
}

function ReviewDialog({
  reviewing: { review, url },
  pending,
  error,
  onClose,
  onFinish,
}: {
  readonly reviewing: Reviewing;
  readonly pending: boolean;
  readonly error: string | undefined;
  readonly onClose: () => void;
  readonly onFinish: () => void;
}): ReactElement {
  const { files, repository } = review;
  const changes = repository?.changes ?? [];

  return (
    <Dialog
      open
      onClose={onClose}
      title={
        url === undefined ? "Download" : `Export to ${repositoryName(url)}`
      }
      description={
        repository === null
          ? `Every file in it, ${plural(files.length, "file")}.`
          : `What the commit changes, ${plural(changes.length, "file")}. Everything else in the repository stays as it is.`
      }
      size="lg"
    >
      <DialogBody>
        {repository?.anyoneCanRead === true && (
          <p className="mb-3 text-label font-medium text-waiting">
            Anyone can read this repository.
          </p>
        )}
        {repository !== null && repository.anyoneCanRead === null && (
          <p className="mb-3 text-label text-fg-dim">
            Pipoca couldn’t tell who can read this repository.
          </p>
        )}
        {repository === null && <Files files={files} />}
        {repository !== null && changes.length === 0 && (
          <EmptyState>The repository already holds all of this.</EmptyState>
        )}
        {changes.length > 0 && (
          <ul
            aria-label="What changes"
            className="overflow-hidden rounded-lg border border-line [&>li:first-child]:border-t-0"
          >
            {changes.map((file) => (
              <FileDiff key={file.path} file={file} />
            ))}
          </ul>
        )}
      </DialogBody>
      <DialogFoot>
        <ErrorText size="caption">{error}</ErrorText>
        <Button
          variant="primary"
          disabled={pending || (repository !== null && changes.length === 0)}
          onClick={onFinish}
        >
          {url === undefined ? "Download" : "Export"}
        </Button>
      </DialogFoot>
    </Dialog>
  );
}

function Address({ url }: { readonly url: string }): ReactElement {
  const [address = "", ref = ""] = url.split("#");
  const short = /^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, 7) : ref;

  return (
    <>
      Goes in as its address, <Code>{address.replace(/^https:\/\//, "")}</Code>
      {short !== "" && `, at ${short}`}
    </>
  );
}

function Code({ children }: { readonly children: ReactNode }): ReactElement {
  return <code className="font-mono text-mono-sm break-all">{children}</code>;
}

// The layer under Profiles it is, if it is one.
function layerOf({ key }: Exportable): Layer | undefined {
  return (["base", "defaults"] as const).find(
    (layer) => key === `profiles/${layerHashes[layer]}`,
  );
}

// owner/name is a repository on github.com.
function addressOf(typed: string): string {
  return /^[\w.-]+\/[\w.-]+$/.test(typed)
    ? `https://github.com/${typed}`
    : typed;
}

function profileSays(thing: Exportable, holds: string): string {
  const { from } = thing;

  return [
    layerOf(thing) === undefined ? holds : "Goes in as a Profile",
    from !== null &&
      `Came from ${repositoryName(from)}, which the export will say`,
  ]
    .filter((part) => part !== false && part !== "")
    .map((sentence) => `${String(sentence)}.`)
    .join(" ");
}

function namesOf(uses: Exportable["uses"]): string {
  return new Intl.ListFormat("en").format(uses.map(({ name }) => name));
}

function standing(picked: number, suspects: number): string {
  if (picked === 0) {
    return "Pick what to export";
  }

  return suspects > 0
    ? `${plural(suspects, "thing")} to fix first`
    : `${String(picked)} picked`;
}
