import type { Session, Workspace } from "@pipoca/protocol";
export { ago } from "@pipoca/plugins/web";

const removalText = {
  pending: "removing workspace",
  forced: "deleting workspace",
  removed: "workspace removed",
  kept: "unpushed work",
} as const;

// A Session without a title goes by its folder or repository, if it has one.
export function sessionTitle({ title, workspace }: Session): string {
  const empty =
    workspace.kind === "repositories" && workspace.repositories.length === 0;

  return title ?? (empty ? "New session" : shortName(workspace));
}

export function describe(session: Session): string {
  if (session.archivedAt !== null) {
    return session.workspaceRemoval === null
      ? "archived"
      : `archived, ${removalText[session.workspaceRemoval]}`;
  }

  if (session.waitsFor !== null) {
    return `queued, waiting for ${session.waitsFor}`;
  }

  const status = session.status === "sleeping" ? "asleep" : session.status;

  return session.online ? status : `${status}, provider offline`;
}

export function workspaceName(workspace: Workspace): string {
  switch (workspace.kind) {
    case "folder":
      return workspace.path;
    case "worktree":
      return `${workspace.path} (${workspace.branch})`;
    case "clone":
      return `${workspace.repository} (${workspace.branch})`;
    case "repositories":
      if (workspace.repositories.length === 0) {
        return "no repositories";
      }

      return `${workspace.repositories.map((r) => r.repository).join(", ")} (${workspace.branch})`;
  }
}

interface SessionBadge {
  readonly state: "working" | "waiting" | "failed" | "offline";
  readonly label: string;
}

// A Session at rest shows no badge, so the ones that need a look stand out.
// An asleep one says so, as its next message takes a moment to wake it.
export function sessionBadge(session: Session): SessionBadge | undefined {
  if (session.archivedAt !== null) {
    return undefined;
  }

  if (!session.online) {
    return { state: "offline", label: "Offline" };
  }

  if (session.waiting) {
    return { state: "waiting", label: "Needs you" };
  }

  if (session.waitsFor !== null) {
    return { state: "offline", label: "Waiting for a runner" };
  }

  switch (session.status) {
    case "queued":
    case "starting":
      return { state: "working", label: "Starting" };
    case "running":
      return { state: "working", label: "Working" };
    case "failed":
      return { state: "failed", label: "Failed" };
    case "interrupted":
      return { state: "offline", label: "Interrupted" };
    case "sleeping":
      return { state: "offline", label: "Asleep" };
    case "idle":
    case "stopped":
      return undefined;
  }
}

function lastSegment(path: string): string {
  const parts = path
    .replace(/\.git$/, "")
    .split(/[/:]/)
    .filter((part) => part !== "");

  return parts.at(-1) ?? path;
}

// The few words that name a workspace in a list: its folder or repository.
export function shortName(workspace: Workspace): string {
  switch (workspace.kind) {
    case "folder":
    case "worktree":
      return lastSegment(workspace.path);
    case "clone":
      return lastSegment(workspace.repository);
    case "repositories": {
      const [first, ...rest] = workspace.repositories;
      const name = first ? lastSegment(first.repository) : "an empty folder";

      return rest.length === 0 ? name : `${name} +${String(rest.length)}`;
    }
  }
}
