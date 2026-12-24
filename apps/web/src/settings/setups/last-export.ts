// What someone last picked to export and where, kept in the browser, so
// exporting again takes one button.
export interface LastExport {
  readonly picks: readonly string[];
  readonly url: string;
  // The hashes of what looks like a key and isn't one.
  readonly notKeys: readonly string[];
}

const none: LastExport = { picks: [], url: "", notKeys: [] };

const keyFor = (team: boolean): string =>
  `pipoca.export.${team ? "team" : "mine"}`;

export function lastExport(team: boolean): LastExport {
  try {
    const kept = JSON.parse(
      localStorage.getItem(keyFor(team)) ?? "{}",
    ) as Partial<LastExport>;

    return { ...none, ...kept };
  } catch {
    return none;
  }
}

export function rememberExport(team: boolean, last: LastExport): void {
  try {
    localStorage.setItem(keyFor(team), JSON.stringify(last));
  } catch {
    // Without storage, the next export starts empty.
  }
}
