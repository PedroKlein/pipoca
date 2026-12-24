// What a plugin's things look like in a setup repository, so people can
// share them (ADR 0091).
export interface Sharing {
  // Reads what is in one folder, its files by path, without saving anything.
  // A BadRequest says why it can't be set up.
  readonly read: (files: Readonly<Record<string, string>>) => SharedItem;
}

export interface SharedItem {
  // What it does in a line, such as when a routine runs.
  readonly summary: string;
  // What else it does or sets, so nothing in it goes unseen.
  readonly also?: readonly string[];
  // Whether it holds code that would run.
  readonly runsCode?: boolean;
  // What the person has to fill in, such as "the repository".
  readonly missing?: readonly string[];
  // The paths of the Profiles it names, which are theirs once imported.
  readonly profiles?: readonly string[];
  // What the web part's setUp opens the plugin's form with, as JSON.
  readonly value: unknown;
}
