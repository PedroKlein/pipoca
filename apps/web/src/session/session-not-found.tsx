import { buttonClass } from "@pipoca/ui";
import type { ReactElement, ReactNode } from "react";
import { href } from "../router";
import { MenuButton } from "../shell/plugin-page";

export function SessionNotFound({
  primary,
  crumb,
  onMenu,
}: {
  readonly primary: boolean;
  readonly crumb: ReactNode;
  readonly onMenu: (() => void) | undefined;
}): ReactElement {
  return (
    <section
      id={primary ? "session" : undefined}
      aria-label="Session not found"
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="flex items-center gap-2 p-2 empty:hidden">
        {onMenu && (
          <span className="hidden drawer:contents">
            <MenuButton onMenu={onMenu} />
          </span>
        )}
        {crumb}
      </div>
      <div
        role="alert"
        className="m-auto flex max-w-sm flex-col items-center gap-3 p-8 text-center"
      >
        <h1 className="text-title font-semibold text-fg-strong">
          You can&apos;t open this Session
        </h1>
        <p className="text-fg-dim">
          The link may be wrong, or the Session belongs to someone who
          hasn&apos;t shared it with you.
        </p>
        <a href={href("home")} className={buttonClass()}>
          Go to Home
        </a>
      </div>
    </section>
  );
}
