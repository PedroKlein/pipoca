import type { ApiReply } from "@pipoca/protocol";
import { Button, Code, Notice } from "@pipoca/ui";
import type { ReactElement } from "react";
import { useMe, useQuery } from "../data/hooks";

interface Git {
  readonly missing: boolean;
  readonly notice: ReactElement | null;
}

// A solo install runs Sessions on its own machine, which may have no git
// (ADR 0089).
export function useGit(): Git {
  const { solo } = useMe();
  const { data, reload } = useQuery("me.machine", {}, { enabled: solo });
  const missing = solo && data?.git === false;

  return {
    missing,
    notice: missing ? <GitMissing machine={data} onCheck={reload} /> : null,
  };
}

function GitMissing({
  machine,
  onCheck,
}: {
  readonly machine: NonNullable<ApiReply<"me.machine">>;
  readonly onCheck: () => void;
}): ReactElement {
  return (
    <Notice
      tone="waiting"
      icon="info"
      role="status"
      title="Pipoca needs git to work in a folder"
      action={<Button onClick={onCheck}>Check again</Button>}
    >
      {machine.mac ? (
        <>
          Run <Code>xcode-select --install</Code> in a terminal.
        </>
      ) : (
        "Install it with your system's package manager."
      )}{" "}
      Until then, Pi can work without a folder.
    </Notice>
  );
}
