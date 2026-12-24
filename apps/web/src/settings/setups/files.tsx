import type { SetupFile } from "@pipoca/protocol";
import type { ReactElement } from "react";

export function Files({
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
