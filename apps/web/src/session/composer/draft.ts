import { type RefObject, useEffect } from "react";

const keyOf = (sessionId: string): string => `pipoca-draft-${sessionId}`;

// Keeps what was typed and not sent when the person leaves the Session or
// reloads. This tab's storage goes with the tab, so nobody else finds it.
export function useDraft(
  sessionId: string,
  textRef: RefObject<HTMLTextAreaElement | null>,
  hidden: boolean,
): void {
  useEffect(() => {
    const box = textRef.current;

    if (box === null) {
      return;
    }

    if (box.value === "") {
      box.value = read(sessionId);
    }

    const save = (): void => {
      write(sessionId, box.value);
    };

    addEventListener("pagehide", save);

    return () => {
      removeEventListener("pagehide", save);
      save();
    };
  }, [sessionId, textRef, hidden]);
}

function read(sessionId: string): string {
  try {
    return sessionStorage.getItem(keyOf(sessionId)) ?? "";
  } catch {
    return "";
  }
}

function write(sessionId: string, text: string): void {
  try {
    if (text === "") {
      sessionStorage.removeItem(keyOf(sessionId));
    } else {
      sessionStorage.setItem(keyOf(sessionId), text);
    }
  } catch {
    // The browser refuses to store anything, so the draft goes.
  }
}
