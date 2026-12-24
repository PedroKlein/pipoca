import type { WebPart } from "@pipoca/plugins/web";
import type { Group } from "../src/group";
import type { Routine } from "../src/routine";
import type { SharedValue } from "../src/sharing";
import { openInForm } from "./create";
import { openGroupForm } from "./groups";

// Opens the form for a routine or a group of a setup repository, with the
// Profiles the person imported in place of the paths they had there.
export const setUpShared: NonNullable<WebPart["setUp"]> = (
  value,
  { team, profile },
) => {
  const shared = value as SharedValue;
  const prefix = team ? "team/" : "";

  if (shared.kind === "routine") {
    openInForm(prefix, routineWith(shared.routine, profile), shared.name);

    return;
  }

  openGroupForm(prefix, {
    group: groupWith(shared.group, profile),
    routines: Object.fromEntries(
      Object.entries(shared.routines).map(([name, routine]) => [
        name,
        routineWith(routine, profile),
      ]),
    ),
  });
};

type ProfileAt = (path: string) => string | undefined;

function routineWith(routine: Routine, profileAt: ProfileAt): Routine {
  if (routine.do.kind === "message") {
    return routine;
  }

  const { profile: path, ...work } = routine.do;
  const profile = path === undefined ? undefined : profileAt(path);

  return {
    ...routine,
    do: { ...work, ...(profile !== undefined && { profile }) },
  };
}

function groupWith({ defaults, ...group }: Group, profileAt: ProfileAt): Group {
  const profile =
    defaults?.profile === undefined ? undefined : profileAt(defaults.profile);

  return { ...group, ...(profile !== undefined && { defaults: { profile } }) };
}
