import { BadRequest, type SharedItem, type Sharing } from "@pipoca/plugins";
import type { DeclaredEvent } from "@pipoca/protocol";
import { type Group, groupFile, groupOf } from "./group";
import {
  type Condition,
  type Routine,
  routineOf,
  type Trigger,
} from "./routine";
import { messageOf, omit, routineName } from "./run-text";
import { alsoWords, anyRepository, triggerWords } from "./words";

// What the form opens with to set up a shared routine or group.
export type SharedValue =
  | {
      readonly kind: "routine";
      readonly name: string;
      readonly routine: Routine;
    }
  | {
      readonly kind: "group";
      readonly group: Group;
      readonly routines: Readonly<Record<string, Routine>>;
    };

// A routine as <name>.json, or a group as group.json beside its routines, in
// a setup repository (ADR 0091).
export function routineSharing(
  events: () => readonly DeclaredEvent[],
): Sharing {
  return {
    read: (files) => {
      const routines = Object.keys(files).flatMap((file) => {
        const name = file === groupFile ? undefined : routineName(file);

        return name === undefined
          ? []
          : [[name, parsed(file, files[file], routineOf)] as const];
      });

      const group =
        groupFile in files
          ? parsed(groupFile, files[groupFile], groupOf)
          : undefined;

      if (group !== undefined) {
        return sharedGroup(group, routines, events());
      }

      const [only, ...others] = routines;

      if (only === undefined || others.length > 0) {
        throw new BadRequest(`it needs one routine's file, or a ${groupFile}`);
      }

      return sharedRoutine(...only, events());
    },
  };
}

function sharedRoutine(
  name: string,
  given: Routine,
  events: readonly DeclaredEvent[],
): SharedItem {
  const routine = omit(withoutPlaces(given), "coordinator");
  const [first] = routine.when;

  return {
    summary:
      first === undefined ? "" : triggerWords(first, (each) => each, events),
    also: alsoWords(routine, (each) => each, events),
    runsCode: runsCode([routine]),
    missing: [
      ...(namesRepository(routine) ? ["the repository"] : []),
      ...missingIn([given]),
    ],
    profiles: profilesIn([routine]),
    value: { kind: "routine", name, routine } satisfies SharedValue,
  };
}

function sharedGroup(
  { title, defaults, limits, budget }: Group,
  members: readonly (readonly [string, Routine])[],
  events: readonly DeclaredEvent[],
): SharedItem {
  const profile = defaults?.profile;

  const group: Group = {
    title,
    repositories: [],
    ...(profile !== undefined && { defaults: { profile } }),
    ...(limits !== undefined && { limits }),
    ...(budget !== undefined && { budget }),
  };

  const routines = members.map(
    ([name, routine]) => [name, inGroup(withoutPlaces(routine))] as const,
  );

  const all = routines.map(([, routine]) => routine);

  return {
    summary:
      all.length === 0
        ? "A group without routines"
        : `A group of ${all.map((routine) => routine.title).join(", ")}`,
    also: all.flatMap((routine) =>
      alsoWords(routine, (each) => each, events).map(
        (words) => `${routine.title} ${words}`,
      ),
    ),
    runsCode: runsCode(all),
    missing: [
      "the repositories",
      ...missingIn(members.map(([, each]) => each)),
    ],
    profiles: [
      ...new Set([
        ...(profile === undefined ? [] : [profile]),
        ...profilesIn(all),
      ]),
    ],
    value: {
      kind: "group",
      group,
      routines: Object.fromEntries(routines),
    } satisfies SharedValue,
  };
}

function namesRepository({ when, do: work }: Routine): boolean {
  return (
    (work.kind === "session" && work.workspace.kind === "clone") ||
    when.some(
      (each) =>
        each.kind === "event" &&
        each.where?.some(({ field }) => field === "repository") === true,
    )
  );
}

// What withoutPlaces leaves out besides repositories.
function missingIn(routines: readonly Routine[]): readonly string[] {
  return routines.some(({ results }) => results !== undefined)
    ? ["where its results go"]
    : [];
}

function parsed<T>(
  file: string,
  text: string | undefined,
  read: (value: unknown) => T,
): T {
  try {
    return read(JSON.parse(text ?? ""));
  } catch (error) {
    throw new BadRequest(`${file}: ${messageOf(error)}`);
  }
}

// The routine without what fits only the server it came from: its
// repository, Environment, git user, people and where its results go. A
// condition on a repository keeps a value the form asks to replace, since
// leaving it out would let more events start it. What its author trusted
// goes too: runs that write without proposing or asking, and events from
// people outside the repository.
function withoutPlaces(routine: Routine): Routine {
  if (routine.do.kind === "message") {
    throw new BadRequest("it messages a Session of the server it came from");
  }

  const { timeout } = routine.questions ?? {};

  return {
    ...omit(routine, "actions", "editors", "proposes", "questions", "results"),
    ...(routine.proposes === "always" && { proposes: "always" }),
    ...(routine.actions !== undefined && {
      actions: Object.fromEntries(
        Object.entries(routine.actions).map(([name, limit]) => [
          name,
          {
            max: typeof limit === "number" ? limit : limit.max,
            approve: true,
          },
        ]),
      ),
    }),
    ...(timeout !== undefined && { questions: { timeout } }),
    when: routine.when.map((each) =>
      each.kind === "event" && each.where !== undefined
        ? {
            ...each,
            where: each.where.filter(admitsOnlyMembers(each)).map(elsewhere),
          }
        : each,
    ),
    do: {
      ...omit(routine.do, "environment", "as"),
      workspace:
        routine.do.workspace.kind === "event-repository"
          ? { kind: "event-repository" }
          : { kind: "clone", repository: "" },
    },
  };
}

// Without a condition on who sent it, an event of a git host starts a
// routine only for members of the repository (ADR 0061).
function admitsOnlyMembers({
  event,
}: Extract<Trigger, { kind: "event" }>): (where: Condition) => boolean {
  return ({ field }) =>
    !event.startsWith("git-hosts.") ||
    (field !== "member" && field !== "sender");
}

function elsewhere(condition: Condition): Condition {
  return condition.field === "repository"
    ? { field: "repository", is: anyRepository }
    : condition;
}

function inGroup(routine: Routine): Routine {
  return {
    ...routine,
    when: routine.when.map((each) =>
      each.kind === "event" && each.where !== undefined
        ? {
            ...each,
            where: each.where.map((where) =>
              where.field === "repository"
                ? { field: "repository", inGroup: true as const }
                : where,
            ),
          }
        : each,
    ),
    do:
      routine.do.kind === "session" && routine.do.workspace.kind === "clone"
        ? { ...routine.do, workspace: { kind: "group" } }
        : routine.do,
  };
}

function runsCode(routines: readonly Routine[]): boolean {
  return routines.some(({ when }) =>
    when.some((each) => "check" in each && typeof each.check === "string"),
  );
}

function profilesIn(routines: readonly Routine[]): readonly string[] {
  return [
    ...new Set(
      routines.flatMap(({ do: work }) =>
        work.kind === "session" && work.profile !== undefined
          ? [work.profile]
          : [],
      ),
    ),
  ];
}
