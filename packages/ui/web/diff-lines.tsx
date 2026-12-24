import type { ReactElement } from "react";
import { cn } from "./cn";

interface Line {
  readonly kind: "same" | "added" | "removed";
  readonly text: string;
}

const signs: Readonly<Record<Line["kind"], string>> = {
  added: "+",
  removed: "-",
  same: " ",
};

// The lines of a change, for inside a <pre>.
export function DiffLines({
  lines,
}: {
  readonly lines: readonly Line[];
}): readonly ReactElement[] {
  return lines.map((line, at) => (
    <div
      key={at}
      className={cn(
        "whitespace-pre-wrap",
        line.kind === "added" && "bg-done/15",
        line.kind === "removed" && "bg-failed/15 text-fg-dim line-through",
      )}
    >
      <span aria-hidden>{`${signs[line.kind]} `}</span>
      {line.kind !== "same" && (
        <span className="sr-only">{`${line.kind}: `}</span>
      )}
      {line.text}
    </div>
  ));
}
