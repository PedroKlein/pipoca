import type { PiPackage } from "@pipoca/protocol";
import {
  Badge,
  Button,
  Icon,
  ListInput,
  Row,
  Rows,
  Section,
  Switch,
  TextInput,
} from "@pipoca/ui";
import { type ReactElement, type ReactNode, useEffect, useState } from "react";

export function Packages({
  packages,
  editable,
  onSave,
  allowedScripts,
  allowedBelow,
  onAllowScripts,
  ownTag,
  replaces,
  children,
}: {
  readonly packages: readonly PiPackage[];
  readonly editable: boolean;
  readonly onSave: (packages: readonly PiPackage[]) => void;
  // The npm packages whose install scripts run, here and in the layers below.
  readonly allowedScripts: readonly string[];
  readonly allowedBelow: readonly string[];
  readonly onAllowScripts: (names: readonly string[]) => void;
  // Where the open layer's own rows come from, next to the inherited ones.
  readonly ownTag?: ReactNode;
  // The inherited package one of its own takes the place of.
  readonly replaces?: (source: string) => string | undefined;
  // Rows for the packages the layers below add.
  readonly children?: readonly ReactNode[];
}): ReactElement {
  const [adding, setAdding] = useState(false);
  const latest = useLatest(packages);

  const replace = (index: number, pkg: PiPackage): void => {
    onSave(packages.map((each, n) => (n === index ? pkg : each)));
  };

  return (
    <Section
      title="Packages"
      description="Pi extensions, from npm, git or a folder"
      actions={
        editable && (
          <Button
            onClick={() => {
              setAdding(!adding);
            }}
          >
            <Icon name="plus" />
            Add package
          </Button>
        )
      }
    >
      {adding && (
        <form
          aria-label="Add package"
          onSubmit={(event) => {
            event.preventDefault();
            const source = new FormData(event.currentTarget).get("source");

            if (typeof source === "string" && source.trim() !== "") {
              onSave([...packages, source.trim()]);
              setAdding(false);
            }
          }}
          className="flex gap-2"
        >
          <TextInput
            name="source"
            required
            aria-label="Package source"
            placeholder="npm:pi-subagents, git:… or a path"
            className="flex-1 font-mono"
          />
          <Button type="submit">Add</Button>
        </form>
      )}
      {packages.length + (children?.length ?? 0) > 0 && (
        <Rows label="Packages">
          {children}
          {packages.map((pkg, index) => {
            const source = typeof pkg === "string" ? pkg : pkg.source;
            const pinned = pinnedOf(source);
            const newer = pinned && latest.get(pinned.name);

            const update =
              newer !== undefined &&
              pinned !== undefined &&
              isNewer(newer, pinned.version);

            return (
              <Row
                key={`${source}:${String(index)}`}
                initials={source.slice(0, 2)}
                title={
                  <>
                    {nameOf(source)}
                    {update && <Badge state="working">{newer} available</Badge>}
                  </>
                }
                description={
                  <ReplacedSource
                    source={source}
                    replaced={replaces?.(source)}
                  />
                }
              >
                {ownTag}
                {editable && update && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      replace(
                        index,
                        withSource(pkg, `npm:${pinned.name}@${newer}`),
                      );
                    }}
                  >
                    Update
                  </Button>
                )}
                {editable && (
                  <Button
                    variant="ghost"
                    aria-label={`Remove ${source}`}
                    onClick={() => {
                      onSave(packages.filter((_each, n) => n !== index));
                    }}
                  >
                    Remove
                  </Button>
                )}
                <Switch
                  label={source}
                  labelHidden
                  checked={!isOff(pkg)}
                  disabled={!editable}
                  onChange={(on) => {
                    replace(index, on ? source : offPackage(source));
                  }}
                />
              </Row>
            );
          })}
        </Rows>
      )}
      <InstallScripts
        allowed={allowedScripts}
        below={allowedBelow}
        editable={editable}
        onChange={onAllowScripts}
      />
    </Section>
  );
}

function InstallScripts({
  allowed,
  below,
  editable,
  onChange,
}: {
  readonly allowed: readonly string[];
  readonly below: readonly string[];
  readonly editable: boolean;
  readonly onChange: (names: readonly string[]) => void;
}): ReactElement {
  const others = below.filter((name) => !allowed.includes(name));

  return (
    <details className="text-label text-fg-dim">
      <summary className="cursor-pointer hover:text-fg">
        {allowed.length + others.length === 0
          ? "Install scripts are off"
          : `Install scripts run for ${[...others, ...allowed].join(", ")}`}
      </summary>
      <div className="mt-2 flex flex-col gap-2">
        <p>
          An install script can run any code on the machine. Allow one only for
          an npm package you trust that doesn’t work without it.
          {others.length > 0 &&
            ` A layer below already allows ${others.join(", ")}.`}
        </p>
        {editable && (
          <ListInput
            label="Packages whose install scripts run"
            values={allowed}
            placeholder="better-sqlite3, then Enter"
            onChange={onChange}
          />
        )}
      </div>
    </details>
  );
}

function ReplacedSource({
  source,
  replaced,
}: {
  readonly source: string;
  readonly replaced: string | undefined;
}): ReactElement {
  return (
    <span className="font-mono">
      {source}
      {replaced !== undefined && (
        <>
          {" · replaces "}
          <s>{replaced}</s>
        </>
      )}
    </span>
  );
}

const resourceKinds = ["extensions", "skills", "prompts", "themes"] as const;

// Pi installs a package whose filters are all empty but loads none of it.
function offPackage(source: string): PiPackage {
  return {
    source,
    ...Object.fromEntries(resourceKinds.map((kind) => [kind, []])),
  };
}

function isOff(pkg: PiPackage): boolean {
  return (
    typeof pkg !== "string" &&
    resourceKinds.every((kind) => pkg[kind]?.length === 0)
  );
}

function isNewer(version: string, than: string): boolean {
  const parts = (text: string): readonly number[] =>
    text.split(".").map(Number);

  const [a, b] = [parts(version), parts(than)];
  const index = a.findIndex((part, n) => part !== b[n]);

  return index !== -1 && (a[index] ?? 0) > (b[index] ?? 0);
}

function withSource(pkg: PiPackage, source: string): PiPackage {
  return typeof pkg === "string" ? source : { ...pkg, source };
}

function pinnedOf(
  source: string,
): { readonly name: string; readonly version: string } | undefined {
  const match = /^npm:(@[^/@]+\/[^@]+|[^@]+)@(\d+\.\d+\.\d+)$/.exec(source);

  return match?.[1] === undefined || match[2] === undefined
    ? undefined
    : { name: match[1], version: match[2] };
}

// The latest version on npm of each package pinned to one.
function useLatest(
  packages: readonly PiPackage[],
): ReadonlyMap<string, string> {
  const names = [
    ...new Set(
      packages.flatMap((pkg) => {
        const pinned = pinnedOf(typeof pkg === "string" ? pkg : pkg.source);

        return pinned ? [pinned.name] : [];
      }),
    ),
  ].join(" ");

  const [latest, setLatest] = useState<ReadonlyMap<string, string>>(new Map());

  useEffect(() => {
    if (names === "") {
      return;
    }

    void Promise.all(
      names.split(" ").map(async (name) => {
        const response = await fetch(
          `https://registry.npmjs.org/${name.replace("/", "%2F")}/latest`,
        );

        const { version } = (await response.json()) as { version?: unknown };

        return typeof version === "string" ? [[name, version] as const] : [];
      }),
    )
      .then((found) => {
        setLatest(new Map(found.flat()));
      })
      .catch(() => undefined);
  }, [names]);

  return latest;
}

export function nameOf(source: string): string {
  const name = source
    .replace(/^(npm|git):/, "")
    .replace(/#.*$/, "")
    .replace(/\/+$/, "")
    .split("/")
    .at(-1)
    ?.replace(/(.)@[^@]*$/, "$1");

  return name === undefined || name === "" ? source : name;
}
