import type { Session } from "@pipoca/protocol";

// How long a wake usually takes, past which the chat says it takes longer.
const usualSeconds = 60;

// What the chat says while a Session's Pi starts, or undefined once it runs.
export function wakeLine(
  session: Session,
  { resumes, seconds }: { readonly resumes: boolean; readonly seconds: number },
): { readonly title: string; readonly step: string } | undefined {
  if (
    session.archivedAt !== null ||
    (session.status !== "queued" && session.status !== "starting")
  ) {
    return undefined;
  }

  const title = resumes ? "Waking up Pi" : "Starting Pi";

  const long = seconds >= usualSeconds ? ", taking longer than usual" : "";

  return { title, step: `${stepOf(session)}${long}` };
}

function stepOf(session: Session): string {
  if (!session.online) {
    return "its runner is offline";
  }

  if (session.waitsFor !== null) {
    return `waiting for ${session.waitsFor}`;
  }

  return session.status === "queued"
    ? "waiting for a runner"
    : "loading the Session";
}
