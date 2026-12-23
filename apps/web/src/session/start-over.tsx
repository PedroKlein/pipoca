import { modelName, placesOf, type Session } from "@pipoca/protocol";
import type { ReactElement } from "react";
import { request } from "../data/client";
import { NewSessionForm } from "../shell/new-session";
import type { Choices } from "../shell/workspace";

// Whether nothing is lost by starting a failed Session over as a new one. A
// fork carries a transcript, and a plugin's Session belongs to its work.
export function neverStarted({ status, plugin, workspace }: Session): boolean {
  return (
    status === "failed" &&
    plugin === null &&
    !(workspace.kind === "clone" && workspace.forked === true) &&
    !(
      workspace.kind === "repositories" &&
      workspace.repositories.some(({ forked }) => forked === true)
    )
  );
}

// The New session composer as the failed Session was started, whose place the
// new one takes.
export function StartOver({
  session,
}: {
  readonly session: Session;
}): ReactElement {
  const team = session.ownedBy === "team";

  return (
    <div className="mx-auto w-full max-w-chat px-4 pb-4">
      <NewSessionForm
        key={session.id}
        boxed
        team={team}
        first={{
          text: session.firstMessage ?? "",
          attachments: [],
          choices: choicesOf(session),
          startPoint: startPointOf(session),
          steer: session.access.kind === "view" ? "view" : "team",
        }}
        placeholder="What should Pi do? Leave it empty to start idle."
        action="Try again"
        onStarted={() => {
          // The new one runs either way; the failed one only stays listed.
          request("sessions.update", {
            params: { id: session.id },
            body: { archived: true },
          }).catch(() => undefined);
        }}
      />
    </div>
  );
}

function choicesOf(session: Session): Choices {
  return {
    environment: session.environmentId,
    where: placesOf(session.workspace),
    share: session.workspace.kind === "folder",
    model: session.model === null ? "" : modelName(session.model),
    thinking: session.thinking ?? "",
    profile: session.profileId,
  };
}

function startPointOf({ workspace }: Session): string {
  switch (workspace.kind) {
    case "folder":
      return "";
    case "worktree":
    case "clone":
      return workspace.startPoint ?? "";
    case "repositories":
      return workspace.repositories[0]?.startPoint ?? "";
  }
}
