import {
  type DiffLine,
  type FileChange,
  lineDiff,
  type NewerVersion,
  type RepositorySource,
} from "@pipoca/protocol";
import {
  Badge,
  Button,
  DiffLines,
  ErrorText,
  Notice,
  plural,
  Row,
  Rows,
  Section,
  useConfirm,
} from "@pipoca/ui";
import { type ReactElement, useState } from "react";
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
  readonly take: (version: {
    readonly commit: string;
    readonly second: boolean;
  }) => Promise<unknown>;
}): ReactElement {
  const [putOff, setPutOff] = useState<string>();
  const [compared, setCompared] = useState(false);
  const [ask, asking] = useConfirm();

  const newer = useLoad(`newer ${kind} ${id} ${source.commit}`, load, {
    topics: ["profiles", "templates"],
  });

  const taking = useAction(take);
  const found = newer.data;

  const shown =
    found !== undefined && found.files.length > 0 && found.commit !== putOff
      ? found
      : undefined;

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
          `, taken on ${new Date(source.takenAt).toLocaleDateString([], { day: "numeric", month: "long" })}`}
        . {statusOf(found, newer.error)}
      </Notice>
      {shown && (
        <Section
          title="A newer version"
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
                    <Badge state="waiting">Runs new code</Badge>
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
              shown.files.map((file) => <Change key={file.path} file={file} />)}
          </Rows>
          <ErrorText size="caption">{taking.error}</ErrorText>
        </Section>
      )}
      {asking}
    </div>
  );
}

function statusOf(
  found: NewerVersion | undefined,
  error: string | undefined,
): string {
  if (error !== undefined) {
    return `Pipoca couldn’t look for a newer version: ${error}`;
  }

  if (found === undefined) {
    return "Looking for a newer version…";
  }

  return found.files.length === 0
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

function Change({
  file: { path, before, after },
}: {
  readonly file: FileChange;
}): ReactElement {
  const all = (kind: DiffLine["kind"], text: string): readonly DiffLine[] =>
    text.split("\n").map((line) => ({ kind, text: line }));

  const lines =
    before === null || after === null
      ? all(before === null ? "added" : "removed", after ?? before ?? "")
      : lineDiff(before, after);

  return (
    <li className="border-t border-line bg-panel px-4 py-3">
      <pre aria-label={path} className="font-mono text-mono-sm">
        <div className="mb-1 text-fg-dim">
          {path}
          {before === null && " (new)"}
          {after === null && " (removed)"}
        </div>
        {lines === undefined ? (
          `Too many lines changed to compare. The new file:\n${after ?? ""}`
        ) : (
          <DiffLines
            lines={nearChanges(
              lines.at(-1)?.text === "" ? lines.slice(0, -1) : lines,
            )}
          />
        )}
      </pre>
    </li>
  );
}

const context = 3;

// The changed lines with a few around each, and a mark for what is left out.
function nearChanges(lines: readonly DiffLine[]): readonly DiffLine[] {
  const near = lines.map((_line, at) =>
    lines
      .slice(Math.max(0, at - context), at + context + 1)
      .some(({ kind }) => kind !== "same"),
  );

  return lines.flatMap((line, at) => {
    if (near[at] === true) {
      return [line];
    }

    return at === 0 || near[at - 1] === true
      ? [{ kind: "same" as const, text: "⋯" }]
      : [];
  });
}
