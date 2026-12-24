import type { NewerVersion, RepositorySource } from "@pipoca/protocol";
import {
  Badge,
  Button,
  ErrorText,
  Notice,
  plural,
  Row,
  Rows,
  Section,
  useConfirm,
} from "@pipoca/ui";
import { type ReactElement, useState } from "react";
import { FileDiff } from "./file-diff";
import { useAction, useLoad } from "../data/hooks";

// Where a Profile or a template came from, and the newer version there, which
// a person looks at and then takes (ADR 0091).
export function CameFrom({
  id,
  name,
  kind,
  source,
  load,
  take,
}: {
  readonly id: string;
  readonly name: string;
  readonly kind: "Profile" | "template";
  readonly source: RepositorySource;
  readonly load: () => Promise<NewerVersion>;
  readonly take: (version: Taking) => Promise<unknown>;
}): ReactElement {
  const newer = useLoad(`newer ${kind} ${id} ${source.commit}`, load, {
    topics: ["profiles", "templates"],
  });

  return (
    <div className="mt-6">
      <Notice
        action={
          newer.error !== undefined && (
            <Button size="sm" onClick={newer.reload}>
              Try again
            </Button>
          )
        }
      >
        From <span className="font-mono">{source.path}</span> in{" "}
        <span className="font-mono break-all">{source.url}</span> at{" "}
        <span className="font-mono">{source.commit.slice(0, 7)}</span>
        {source.takenAt !== undefined &&
          `, taken on ${dayOf(source.takenAt)}`}.{" "}
        {statusOf(newer.data && [newer.data], newer.error)}
      </Notice>
      {newer.data && (
        <Newer
          title="A newer version"
          name={name}
          kind={kind}
          found={newer.data}
          take={take}
        />
      )}
    </div>
  );
}

export interface Taking {
  readonly commit: string;
  readonly second: boolean;
}

// The changes of a newer version and what a person can do with them, or
// nothing when there are none.
export function Newer({
  title,
  name,
  kind,
  found,
  take,
}: {
  readonly title: string;
  readonly name: string;
  readonly kind: "Profile" | "template";
  readonly found: NewerVersion;
  readonly take: (version: Taking) => Promise<unknown>;
}): ReactElement {
  const [putOff, setPutOff] = useState<string>();
  const [compared, setCompared] = useState(false);
  const [ask, asking] = useConfirm();
  const taking = useAction(take);

  const shown =
    found.files.length > 0 && found.commit !== putOff ? found : undefined;

  const replace = async (version: NewerVersion): Promise<void> => {
    const sure =
      !version.edited ||
      (await ask({
        title: `Replace your ${name}?`,
        description: `Your edits to it are lost. Pipoca doesn’t merge the two.`,
        confirm: "Replace mine",
        danger: true,
      }));

    if (sure) {
      await taking.run({ commit: version.commit, second: false });
    }
  };

  return (
    <>
      {shown && (
        <Section
          title={title}
          description={
            <>
              at <span className="font-mono">{shown.commit.slice(0, 7)}</span>
            </>
          }
        >
          <Rows label={`Newer version of ${name}`} className="overflow-hidden">
            <Row
              title={
                <>
                  {shown.edited
                    ? "You edited your copy"
                    : "You have not edited your copy"}
                  {shown.edited && <Badge state="waiting">Pick one</Badge>}
                  {shown.runsCode && (
                    <Badge state="waiting">
                      Runs or connects to new things
                    </Badge>
                  )}
                </>
              }
              description={
                shown.edited
                  ? "Replacing it loses your edits. Pipoca doesn’t merge the two."
                  : summaryOf(shown)
              }
            >
              {shown.edited ? (
                <>
                  <Button
                    variant="ghost"
                    aria-expanded={compared}
                    onClick={() => {
                      setCompared(!compared);
                    }}
                  >
                    Compare
                  </Button>
                  <Button
                    disabled={taking.pending}
                    onClick={() => void replace(shown)}
                  >
                    Replace mine
                  </Button>
                  <Button
                    disabled={taking.pending}
                    onClick={() =>
                      void taking.run({ commit: shown.commit, second: true })
                    }
                  >
                    Add as a second {kind}
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setPutOff(shown.commit);
                    }}
                  >
                    Not now
                  </Button>
                  <Button
                    variant="primary"
                    disabled={taking.pending}
                    onClick={() => void replace(shown)}
                  >
                    Take the new version
                  </Button>
                </>
              )}
            </Row>
            {(!shown.edited || compared) &&
              shown.files.map((file) => (
                <FileDiff key={file.path} file={file} />
              ))}
          </Rows>
          <ErrorText size="caption">{taking.error}</ErrorText>
        </Section>
      )}
      {asking}
    </>
  );
}

export function dayOf(time: string): string {
  return new Date(time).toLocaleDateString([], {
    day: "numeric",
    month: "long",
  });
}

export function statusOf(
  found: readonly NewerVersion[] | undefined,
  error: string | undefined,
): string {
  if (error !== undefined) {
    return `Pipoca couldn’t look for a newer version: ${error}`;
  }

  if (found === undefined) {
    return "Looking for a newer version…";
  }

  return found.every(({ files }) => files.length === 0)
    ? "This is the newest version."
    : "Nothing below reaches your Sessions until you take it.";
}

function summaryOf({ files }: NewerVersion): string {
  const counts = [
    [files.filter(({ before }) => before === null).length, "new"],
    [
      files.filter(({ before, after }) => before !== null && after !== null)
        .length,
      "changed",
    ],
    [files.filter(({ after }) => after === null).length, "removed"],
  ] as const;

  return counts
    .filter(([count]) => count > 0)
    .map(([count, how]) => plural(count, `${how} file`))
    .join(", ");
}
