import type { DeclaredEvent } from "@pipoca/protocol";
import type { ReactElement } from "react";
import type { Routine } from "../src/routine";
import { alsoWords } from "../src/words";

// What a routine does that its sentence doesn't say.
export function AlsoLine({
  routine,
  titleOf,
  events,
}: {
  readonly routine: Partial<Routine>;
  readonly titleOf: (name: string) => string;
  readonly events: readonly DeclaredEvent[];
}): ReactElement | null {
  const also = alsoWords(routine, titleOf, events);

  return also.length === 0 ? null : (
    <p className="mt-2 text-label text-waiting">It also {also.join(", ")}.</p>
  );
}
