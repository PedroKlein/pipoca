import { diffSteps } from "@pipoca/protocol";

// Past this many changed words a side, comparing takes too long.
const maxWords = 1500;

// Where some text sits in a longer one, from start up to end.
export interface Span {
  readonly start: number;
  readonly end: number;
}

interface Word extends Span {
  readonly text: string;
}

// Words never run across pieces, such as the text of two elements.
function words(pieces: readonly string[]): Word[] {
  let at = 0;

  return pieces.flatMap((piece) => {
    const found = [...piece.matchAll(/\S+/g)].map((match) => ({
      text: match[0],
      start: at + match.index,
      end: at + match.index + match[0].length,
    }));

    at += piece.length;

    return found;
  });
}

// The runs of words only before has, and only after has, by where they sit
// in each text the pieces make. Undefined when too many changed to compare.
export function textChanges(
  before: readonly string[],
  after: readonly string[],
): { readonly removed: Span[]; readonly added: Span[] } | undefined {
  const a = words(before);
  const b = words(after);

  const found = diffSteps(
    a.map(({ text }) => text),
    b.map(({ text }) => text),
    maxWords,
  );

  if (found === undefined) {
    return undefined;
  }

  const removed: Span[] = [];
  const added: Span[] = [];

  const extend = (runs: Span[], word: Word, continues: boolean): void => {
    const open = runs.at(-1);

    if (continues && open !== undefined) {
      runs[runs.length - 1] = { start: open.start, end: word.end };
    } else {
      runs.push({ start: word.start, end: word.end });
    }
  };

  let i = 0;
  let j = 0;
  let removing = false;
  let adding = false;

  for (const kind of found) {
    if (kind === "same") {
      i++;
      j++;
      removing = false;
      adding = false;
    } else if (kind === "removed") {
      const word = a[i++];

      if (word !== undefined) {
        extend(removed, word, removing);
      }

      removing = true;
    } else {
      const word = b[j++];

      if (word !== undefined) {
        extend(added, word, adding);
      }

      adding = true;
    }
  }

  return { removed, added };
}
