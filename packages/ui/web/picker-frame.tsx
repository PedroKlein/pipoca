import type { KeyboardEvent, ReactElement, ReactNode, RefObject } from "react";
import { cn } from "./cn";
import { Icon } from "./icon";

// What every picker shares: the chip that opens its list, and closing the
// list on Escape or when focus leaves it.
export function PickerFrame({
  trigger,
  open,
  label,
  children,
  panel,
  className,
  tabIndex,
  onOpen,
  onClose,
  onKeyDown,
}: {
  readonly trigger: RefObject<HTMLButtonElement | null>;
  readonly open: boolean;
  // Left out when the chip's own text already names it.
  readonly label?: string;
  readonly children: ReactNode;
  readonly panel: ReactNode;
  readonly className: string;
  readonly tabIndex?: number;
  readonly onOpen: () => void;
  readonly onClose: () => void;
  readonly onKeyDown?: (event: KeyboardEvent) => void;
}): ReactElement {
  return (
    <div
      className="relative inline-flex"
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          // Closes the list, not the dialog around it.
          event.preventDefault();
          event.stopPropagation();
          onClose();
          trigger.current?.focus();
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          onClose();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        tabIndex={tabIndex}
        onClick={open ? onClose : onOpen}
        onKeyDown={onKeyDown}
        className={className}
      >
        <span className="truncate">{children}</span>
        <Icon name="chevron-down" className="size-3 shrink-0 text-fg-dim" />
      </button>
      {open && panel}
    </div>
  );
}

export const chipClass = (quiet: boolean): string =>
  cn(
    "inline-flex max-w-64 cursor-pointer items-center gap-1.5 transition-colors duration-150 hover:bg-hover aria-expanded:bg-hover",
    quiet
      ? "h-7 rounded-md px-2 text-caption text-fg-dim hover:text-fg aria-expanded:text-fg"
      : "h-8 rounded-full border border-line bg-elevated px-3 text-label text-fg shadow-xs hover:border-line-strong aria-expanded:border-line-focus",
  );

// The arrows move through a picker's rows and Enter picks the active one.
export function rowKeys(
  event: KeyboardEvent,
  {
    rows,
    move,
    pick,
  }: {
    readonly rows: number;
    readonly move: (to: (active: number) => number) => void;
    readonly pick: () => void;
  },
): void {
  switch (event.key) {
    case "ArrowDown":
      event.preventDefault();
      move((active) => Math.min(active + 1, rows - 1));
      break;
    case "ArrowUp":
      event.preventDefault();
      move((active) => Math.max(active - 1, 0));
      break;
    case "Enter":
      event.preventDefault();
      pick();
  }
}
