import { type ReactElement, useState } from "react";
import { PluginBoundary } from "../plugin-boundary";
import { fillsOf } from "../plugins";
import { SetupReminders } from "../setup/reminders";
import { NewSessionForm } from "./new-session";
import { MenuButton } from "./plugin-page";

const modeKey = "pipoca.home";

// Home starts a Session, and one line switches its message box to the
// assistant's, which a plugin draws (ADR 0089).
export function Home({
  step,
  onMenu,
}: {
  // The setup step open over it, on a solo install.
  readonly step: string | undefined;
  readonly onMenu: () => void;
}): ReactElement {
  const assistant = fillsOf("home")[0];
  const [asks, setAsks] = useState(askedLast);
  const asking = asks && assistant !== undefined;

  const toggle = (): void => {
    setAsks(!asking);
    rememberAsking(!asking);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="hidden p-2 drawer:block">
        <MenuButton onMenu={onMenu} />
      </div>
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-4 py-12 md:py-24">
        <h1 className="text-center font-serif text-display font-light sm:text-hero text-fg-strong">
          What should Pi work on?
        </h1>
        {asking ? (
          <PluginBoundary name={assistant.plugin}>
            <assistant.Component />
          </PluginBoundary>
        ) : (
          <NewSessionForm
            boxed
            placeholder="Describe a task, for example: fix the failing tests"
          />
        )}
        {assistant && (
          <p className="text-center text-label text-fg-dim">
            <button
              type="button"
              onClick={toggle}
              className="cursor-pointer font-medium text-fg underline decoration-line-strong underline-offset-4 hover:decoration-fg"
            >
              {asking
                ? "Start a Session in a folder instead"
                : "Ask the assistant instead"}
            </button>
            {!asking && ". It can set up Projects and routines for you."}
          </p>
        )}
        <SetupReminders opened={step} />
      </div>
    </div>
  );
}

function askedLast(): boolean {
  try {
    return localStorage.getItem(modeKey) === "assistant";
  } catch {
    return false;
  }
}

function rememberAsking(asking: boolean): void {
  try {
    localStorage.setItem(modeKey, asking ? "assistant" : "session");
  } catch {
    // The choice only lasts this visit.
  }
}
