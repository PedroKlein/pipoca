import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BadRequest, type Owner } from "@pipoca/plugins";
import { type Group, groupFile, groupOf } from "./group";
import {
  type Condition,
  namePattern,
  type Routine,
  routineOf,
  runEnded,
} from "./routine";
import { messageOf } from "./run-text";

// Makes a group with its routines by name, or nothing when one doesn't fit.
// One whose name is taken gets another.
export type CreateGroup = (
  owner: Owner,
  name: string,
  group: unknown,
  routines: Readonly<Record<string, unknown>>,
  personId: string,
) => void;

export interface GroupFiles {
  readonly fits: (
    owner: Owner,
    routine: Routine,
    group: Group | undefined,
    // The routines saved with it, by name.
    among?: Readonly<Record<string, Routine>>,
  ) => void;
  readonly hasGroup: (owner: Owner, name: string) => boolean;
  readonly hasRoutine: (owner: Owner, name: string) => boolean;
  readonly groupDirOf: (owner: Owner, group: string) => string;
  readonly created: (owner: Owner, name: string, by: string) => void;
  readonly reload: () => void;
}

export function groupMaker({
  fits,
  hasGroup,
  hasRoutine,
  groupDirOf,
  created,
  reload,
}: GroupFiles): CreateGroup {
  const checked = (
    owner: Owner,
    name: string,
    group: Group,
    members: Readonly<Record<string, Routine>>,
  ): void => {
    if (!namePattern.test(name)) {
      throw new Error(
        "a group's name is lower-case letters, digits and dashes",
      );
    }

    if (hasGroup(owner, name)) {
      throw new Error(`there is a group ${name} already`);
    }

    for (const [at, routine] of Object.entries(members)) {
      if (!namePattern.test(at)) {
        throw new Error(`${at} isn't a routine's name`);
      }

      if (hasRoutine(owner, at)) {
        throw new Error(`there is a routine ${at} already`);
      }

      try {
        fits(owner, routine, group, members);
      } catch (error) {
        throw new Error(`${at}: ${messageOf(error)}`, { cause: error });
      }
    }

    if (
      Object.values(members).filter(({ coordinator }) => coordinator === true)
        .length > 1
    ) {
      throw new Error("a group has one coordinator");
    }
  };

  // The routines under names the owner has free, with those that follow one
  // another still doing so.
  const underFreeNames = (
    owner: Owner,
    members: Readonly<Record<string, Routine>>,
  ): Readonly<Record<string, Routine>> => {
    const names = new Map<string, string>();

    for (const name of Object.keys(members)) {
      let free = name;

      for (
        let next = 2;
        hasRoutine(owner, free) || (free !== name && free in members);
        next += 1
      ) {
        free = `${name.slice(0, 58)}-${String(next)}`;
      }

      names.set(name, free);
    }

    const renamed = <T>(value: T): T | string =>
      typeof value === "string" ? (names.get(value) ?? value) : value;

    const following = (where: Condition): Condition => {
      if (where.field !== "routine") {
        return where;
      }

      if ("is" in where) {
        return { ...where, is: renamed(where.is) };
      }

      return "oneOf" in where
        ? { ...where, oneOf: where.oneOf.map(renamed) }
        : where;
    };

    return Object.fromEntries(
      Object.entries(members).map(([name, routine]) => [
        names.get(name) ?? name,
        {
          ...routine,
          when: routine.when.map((each) =>
            each.kind === "event" &&
            each.event === runEnded &&
            each.where !== undefined
              ? { ...each, where: each.where.map(following) }
              : each,
          ),
        },
      ]),
    );
  };

  const write = (
    owner: Owner,
    name: string,
    group: Group,
    members: Readonly<Record<string, Routine>>,
    personId: string,
  ): void => {
    const dir = groupDirOf(owner, name);

    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, groupFile), `${JSON.stringify(group, null, 2)}\n`);

    for (const [at, routine] of Object.entries(members)) {
      writeFileSync(
        join(dir, `${at}.json`),
        `${JSON.stringify(routine, null, 2)}\n`,
      );

      created(owner, at, personId);
    }

    reload();
  };

  return (owner, name, given, routines, personId) => {
    try {
      const group = groupOf(given);

      const members = underFreeNames(
        owner,
        Object.fromEntries(
          Object.entries(routines).map(([at, value]) => [at, routineOf(value)]),
        ),
      );

      checked(owner, name, group, members);
      write(owner, name, group, members, personId);
    } catch (error) {
      throw new BadRequest(messageOf(error));
    }
  };
}
