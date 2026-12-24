import { type DiffLine, type FileChange, lineDiff } from "@pipoca/protocol";
import { DiffLines } from "@pipoca/ui";
import type { ReactElement } from "react";

// A file of a newer version next to the one here, as an item of a list.
export function FileDiff({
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
