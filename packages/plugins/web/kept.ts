import { useState } from "react";

// State this tab keeps until it is set back to what it starts as, such as
// answers someone is still filling in when they leave the page or reload it.
export function useKept<T>(
  key: string,
  initial: T,
): readonly [T, (next: T) => void] {
  const stored = `pipoca-kept-${key}`;

  const [value, setValue] = useState<T>(
    () => (read(stored) as T | undefined) ?? initial,
  );

  return [
    value,
    (next) => {
      setValue(next);
      write(stored, next === initial ? undefined : next);
    },
  ];
}

function read(key: string): unknown {
  try {
    const text = sessionStorage.getItem(key);

    return text === null ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

function write(key: string, value: unknown): void {
  try {
    if (value === undefined) {
      sessionStorage.removeItem(key);
    } else {
      sessionStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // The browser refuses to store anything, so only this page has it.
  }
}
