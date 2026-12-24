import type { Owner } from "@pipoca/protocol";

// What a plugin's things look like in a setup repository, so people can
// share them (ADR 0091).
export interface Sharing {
  // What a person, or the team, has to share.
  readonly list: (owner: Owner) => readonly Shareable[];
  // One of them as files by path, without what fits only this server. Names
  // each Profile by its path in the setup, or leaves out one that has none.
  readonly export: (
    owner: Owner,
    id: string,
    profilePath: (id: string) => string | undefined,
  ) => Readonly<Record<string, string>>;
  // Reads what is in one folder, its files by path, without saving anything.
  // A BadRequest says why it can't be set up.
  readonly read: (files: Readonly<Record<string, string>>) => SharedItem;
}

export interface Shareable {
  // Names it among the owner's.
  readonly id: string;
  readonly name: string;
  // What it leaves behind, as a sentence, such as its repository.
  readonly without?: string;
  // The ids of the Profiles it names.
  readonly profiles?: readonly string[];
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
