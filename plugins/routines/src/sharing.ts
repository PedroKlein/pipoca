import {
  BadRequest,
  type Owner,
  type Shareable,
  type SharedItem,
  type Sharing,
} from "@pipoca/plugins";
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

// What an owner has, as their files hold it.
export interface OwnRoutines {
  // The ones in the group, or in none.
  readonly routines: (
    owner: Owner,
    group?: string,
  ) => readonly (readonly [string, Routine])[];
  readonly groups: (owner: Owner) => readonly (readonly [string, Group])[];
}

const groupId = "groups/";

// A routine as <name>.json, or a group as group.json beside its routines, in
// a setup repository (ADR 0091).
export function routineSharing(
  events: () => readonly DeclaredEvent[],
  own: OwnRoutines,
): Sharing {
  // One that messages a Session means nothing without it.
  const movable = (
    owner: Owner,
    group?: string,
  ): readonly (readonly [string, Routine])[] =>
    own
      .routines(owner, group)
      .filter(([, { do: work }]) => work.kind === "session");

  return {
    list: (owner) => [
      ...own.groups(owner).map(([name, group]): Shareable => {
        const members = movable(owner, name).map(([, routine]) => routine);
        const profile = group.defaults?.profile;

        return {
          id: `${groupId}${name}`,
          name: group.title,
          without: `With ${plural(members.length, "routine")}, and without its repositories, people and memory.`,
          profiles: [
            ...new Set([
              ...(profile === undefined ? [] : [profile]),
              ...profilesIn(members),
            ]),
          ],
        };
      }),
      ...movable(owner).map(([name, routine]): Shareable => ({
        id: name,
        name: routine.title,
        without: leftBehind(routine),
        profiles: profilesIn([routine]),
      })),
    ],
    export: (owner, id, profilePath) => {
      if (!id.startsWith(groupId)) {
        const [, routine] =
          movable(owner).find(([name]) => name === id) ?? gone(id);

        return {
          [`${id}.json`]: fileText(
            withProfile(
              omit(withoutPlaces(routine), "coordinator"),
              profilePath,
            ),
          ),
        };
      }

      const name = id.slice(groupId.length);

      const [, given] =
        own.groups(owner).find(([each]) => each === name) ?? gone(name);

      const { group, routines } = groupElsewhere(given, movable(owner, name));

      const profile =
        group.defaults?.profile === undefined
          ? undefined
          : profilePath(group.defaults.profile);

      return {
        [groupFile]: fileText({
          ...omit(group, "defaults"),
          ...(profile !== undefined && { defaults: { profile } }),
        }),
        ...Object.fromEntries(
          routines.map(([each, routine]) => [
            `${each}.json`,
            fileText(withProfile(routine, profilePath)),
          ]),
        ),
      };
    },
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

function gone(name: string): never {
  throw new BadRequest(`there is no ${name} to export any more`);
}

function fileText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}

function withProfile(
  routine: Routine,
  profilePath: (id: string) => string | undefined,
): Routine {
  const { do: work } = routine;

  if (work.kind === "message" || work.profile === undefined) {
    return routine;
  }

  const profile = profilePath(work.profile);

  return {
    ...routine,
    do: {
      ...omit(work, "profile"),
      ...(profile !== undefined && { profile }),
    },
  };
}

// What stays on this server, as a sentence.
function leftBehind({
  do: work,
  results,
  editors,
  questions,
}: Routine): string {
  if (work.kind === "message") {
    return "";
  }

  const { workspace, environment, as } = work;

  const left = [
    ...(workspace.kind === "clone"
      ? [`its repository (${repositoryName(workspace.repository)})`]
      : []),
    ...(environment === undefined ? [] : ["its Environment"]),
    ...(as === undefined ? [] : ["its git user"]),
    ...(editors === undefined && questions?.ask === undefined
      ? []
      : ["its people"]),
    ...(results === undefined ? [] : ["where its results go"]),
  ];

  return left.length === 0
    ? ""
    : `Without ${new Intl.ListFormat("en").format(left)}. Whoever imports it picks their own.`;
}

function repositoryName(repository: string): string {
  return repository.replace(/^https:\/\/[^/]+\//, "").replace(/\.git$/, "");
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

// A group and its routines without what fits only the server it came from.
function groupElsewhere(
  { title, defaults, limits, budget }: Group,
  members: readonly (readonly [string, Routine])[],
): {
  readonly group: Group;
  readonly routines: readonly (readonly [string, Routine])[];
} {
  const profile = defaults?.profile;

  return {
    group: {
      title,
      repositories: [],
      ...(profile !== undefined && { defaults: { profile } }),
      ...(limits !== undefined && { limits }),
      ...(budget !== undefined && { budget }),
    },
    routines: members.map(([name, routine]) => [
      name,
      inGroup(withoutPlaces(routine)),
    ]),
  };
}

function sharedGroup(
  given: Group,
  members: readonly (readonly [string, Routine])[],
  events: readonly DeclaredEvent[],
): SharedItem {
  const { group, routines } = groupElsewhere(given, members);
  const profile = group.defaults?.profile;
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
