export interface DiffLine {
  readonly kind: "same" | "added" | "removed";
  readonly text: string;
}

// Past this many changed lines a side, comparing takes too long and too much
// memory: the table is the product of both sides.
const maxLines = 4000;

type Step = "same" | "added" | "removed";

// The steps from before to after, by longest common subsequence after the
// shared start and end. Undefined when the rest is too long to compare.
export function diffSteps(
  a: readonly string[],
  b: readonly string[],
  most: number,
): readonly Step[] | undefined {
  let head = 0;

  while (head < a.length && head < b.length && a[head] === b[head]) {
    head++;
  }

  let tail = 0;

  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }

  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);

  if (x.length > most || y.length > most) {
    return undefined;
  }

  const width = y.length + 1;
  const common = new Uint32Array((x.length + 1) * width);

  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      common[i * width + j] =
        x[i] === y[j]
          ? (common[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(
              common[(i + 1) * width + j] ?? 0,
              common[i * width + j + 1] ?? 0,
            );
    }
  }

  const middle: Step[] = [];
  let i = 0;
  let j = 0;

  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      middle.push("same");
      i++;
      j++;
    } else if (
      i < x.length &&
      (j === y.length ||
        (common[(i + 1) * width + j] ?? 0) >= (common[i * width + j + 1] ?? 0))
    ) {
      middle.push("removed");
      i++;
    } else {
      middle.push("added");
      j++;
    }
  }

  return [
    ...Array<Step>(head).fill("same"),
    ...middle,
    ...Array<Step>(tail).fill("same"),
  ];
}

// The lines that changed from before to after. Undefined when too many
// changed to compare.
export function lineDiff(
  before: string,
  after: string,
): readonly DiffLine[] | undefined {
  const a = before.split("\n");
  const b = after.split("\n");
  const found = diffSteps(a, b, maxLines);

  if (found === undefined) {
    return undefined;
  }

  let i = 0;
  let j = 0;

  return found.map((kind): DiffLine => {
    if (kind === "same") {
      j++;

      return { kind, text: a[i++] ?? "" };
    }

    return kind === "added"
      ? { kind, text: b[j++] ?? "" }
      : { kind, text: a[i++] ?? "" };
  });
}
