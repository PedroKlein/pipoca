import { useNow } from "@pipoca/plugins/web";
import type { Session } from "@pipoca/protocol";
import { type ReactElement, useState } from "react";
import { wakeLine } from "./wake";

// Shown only while Pi starts, so it counts from when the start began.
export function WakeRow({
  session,
  resumes,
}: {
  readonly session: Session;
  readonly resumes: boolean;
}): ReactElement | null {
  const [since] = useState(Date.now);
  const now = useNow(1000);
  const seconds = Math.max(0, Math.round((now - since) / 1000));
  const line = wakeLine(session, { resumes, seconds });

  if (line === undefined) {
    return null;
  }

  return (
    <li
      data-role="wake"
      role="status"
      className="flex min-w-0 items-center gap-2 px-1 text-label text-fg-dim"
    >
      <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-working" />
      <span className="shrink-0 font-medium text-working">{line.title}</span>
      <span className="truncate">{`${line.step} · ${String(seconds)}s`}</span>
    </li>
  );
}
