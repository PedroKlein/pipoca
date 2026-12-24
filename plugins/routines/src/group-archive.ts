import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BadRequest, Forbidden, type Owner } from "@pipoca/plugins";
import { ArchiveTooBig, unzipped } from "@pipoca/protocol";
import { checkChecks } from "./checks";
import { type Group, groupFile, groupOf, withGroup } from "./group";
import type { Imported } from "./model";
import { destinationsOf } from "./results";
import { checkEvents, type Routine, routineOf } from "./routine";
import type { Loaded, LoadedGroup, RoutinesContext } from "./rows";
import { messageOf, omit, routineName } from "./run-text";

// The agents every run finds without a Profile (ADR 0075).
const builtInAgents = ["scout", "worker", "reviewer", "delegate"];

// What an exported group's archive says about itself.
const manifestFile = "pipoca-group.json";

export interface GroupArchives {
  readonly exportGroup: (
    owner: Owner,
    name: string,
    personId: string,
  ) => Promise<Uint8Array>;
  readonly importGroup: (
    owner: Owner,
    bytes: Uint8Array,
    profile: string,
    personId: string,
  ) => Promise<Imported>;
}

interface GroupFiles {
  readonly ownedGroup: (owner: Owner, name: string) => LoadedGroup;
  readonly membersOf: (owner: Owner, group: string) => readonly Loaded[];
  readonly hasGroup: (owner: Owner, name: string) => boolean;
  readonly hasRoutine: (owner: Owner, name: string) => boolean;
  readonly groupDirOf: (owner: Owner, group: string) => string;
  readonly created: (owner: Owner, name: string, by: string) => void;
  readonly reload: () => void;
}

// Groups moving between servers as archives.
export function groupArchives(
  context: Pick<
    RoutinesContext,
    "checks" | "destinations" | "environments" | "events" | "log" | "profiles"
  >,
  {
    ownedGroup,
    membersOf,
    hasGroup,
    hasRoutine,
    groupDirOf,
    created,
    reload,
  }: GroupFiles,
): GroupArchives {
  // A group as one .tar.gz: its folder, and the agent and workflow files
  // its routines start, from each routine's Profile. It holds no secrets:
  // webhook secrets and logins stay on the server.
  const exportGroup = async (
    owner: Owner,
    name: string,
    personId: string,
  ): Promise<Uint8Array> => {
    const each = ownedGroup(owner, name);

    const files: Record<string, string> = {
      [`${name}/${groupFile}`]: each.text,
    };

    const missing = new Set<string>();

    for (const member of membersOf(owner, name)) {
      files[`${name}/${member.name}.json`] = readFileSync(member.file, "utf8");

      const { agents, workflows } = startsOf(member.routine);

      const profile =
        member.routine?.do.kind === "session"
          ? member.routine.do.profile
          : undefined;

      const found =
        profile === undefined
          ? undefined
          : context.profiles.stacked(personId, profile, owner === "team");

      for (const path of [
        ...agents.map((agent) => `agents/${agent}.md`),
        ...workflows.map((workflow) => `workflows/${workflow}.js`),
      ]) {
        const text = found?.[path];

        if (text === undefined) {
          missing.add(path);
        } else {
          files[path] = text;
        }
      }
    }

    files[manifestFile] = `${JSON.stringify(
      { group: name, missing: [...missing].filter((path) => !(path in files)) },
      null,
      2,
    )}\n`;

    context.log("routine group exported", {
      owner,
      name,
      files: Object.keys(files).length,
    });

    return new Bun.Archive(files, { compress: "gzip" }).bytes();
  };

  // A group from an archive another server exported: its agents and
  // workflows go into the Profile, which its runs then start with. What the
  // Profile has already stays as it is.
  const importGroup = async (
    owner: Owner,
    bytes: Uint8Array,
    profile: string,
    personId: string,
  ): Promise<Imported> => {
    const texts = new Map<string, string>();

    try {
      for (const [path, file] of await new Bun.Archive(
        await unzipped(bytes),
      ).files()) {
        texts.set(path.replace(/^\.\//, ""), await file.text());
      }
    } catch (error) {
      throw new BadRequest(
        error instanceof ArchiveTooBig
          ? error.message
          : `not a group's .tar.gz: ${messageOf(error)}`,
      );
    }

    const groupPath = [...texts.keys()].find((path) =>
      new RegExp(`^[a-z0-9][a-z0-9-]{0,62}/${groupFile}$`).test(path),
    );

    const name = groupPath?.split("/")[0];

    if (groupPath === undefined || name === undefined) {
      throw new BadRequest(`the archive has no <group>/${groupFile}`);
    }

    if (hasGroup(owner, name)) {
      throw new BadRequest(`there is a group ${name} already`);
    }

    const known = (environment: string | undefined) =>
      environment !== undefined &&
      context.environments.get(environment) !== undefined;

    let group: Group;
    const routinesIn = new Map<string, Routine>();

    try {
      const given = groupOf(JSON.parse(texts.get(groupPath) ?? ""));
      const { environment, ...defaults } = given.defaults ?? {};

      group = {
        ...given,
        defaults: {
          ...defaults,
          ...(known(environment) && { environment }),
          profile,
        },
      };

      for (const [path, text] of texts) {
        const routineFile = path.slice(name.length + 1);
        const routineAt = routineName(routineFile);

        if (
          !path.startsWith(`${name}/`) ||
          routineFile === groupFile ||
          routineAt === undefined
        ) {
          continue;
        }

        if (hasRoutine(owner, routineAt)) {
          throw new Error(`there is a routine ${routineAt} already`);
        }

        const parsed = routineOf(JSON.parse(text));

        if (owner === "team" && parsed.do.kind === "message") {
          throw new Error(
            `${routineAt}: a team routine starts a Session of its own each time`,
          );
        }

        const routine: Routine =
          parsed.do.kind === "message"
            ? parsed
            : {
                ...parsed,
                do: {
                  ...omit(parsed.do, "profile", "environment"),
                  ...(known(parsed.do.environment) && {
                    environment: parsed.do.environment,
                  }),
                },
              };

        checkEvents(routine, context.events.declared());
        destinationsOf(routine, context.destinations.declared());
        checkChecks(routine, context.checks.declared());
        withGroup(routine, group);
        routinesIn.set(routineAt, routine);
      }
    } catch (error) {
      throw new BadRequest(messageOf(error));
    }

    const found = context.profiles.stacked(personId, profile, owner === "team");

    if (found === undefined) {
      throw new BadRequest(`no Profile ${profile} to put its agents in`);
    }

    const shared = [...texts.entries()].filter(([path]) =>
      /^(agents\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.md|workflows\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.js)$/.test(
        path,
      ),
    );

    const added = Object.fromEntries(
      shared.filter(([path]) => found[path] === undefined),
    );

    if (Object.keys(added).length > 0) {
      try {
        context.profiles.write(personId, profile, owner === "team", added);
      } catch (error) {
        throw new Forbidden(messageOf(error));
      }
    }

    const dir = groupDirOf(owner, name);

    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, groupFile), `${JSON.stringify(group, null, 2)}\n`);

    for (const [routineAt, routine] of routinesIn) {
      writeFileSync(
        join(dir, `${routineAt}.json`),
        `${JSON.stringify(routine, null, 2)}\n`,
      );

      created(owner, routineAt, personId);
    }

    context.log("routine group imported", {
      owner,
      name,
      routines: routinesIn.size,
      added: Object.keys(added).length,
    });

    reload();

    return {
      name,
      routines: [...routinesIn.keys()].sort(),
      added: Object.keys(added),
      kept: shared.flatMap(([path]) => (path in added ? [] : [path])),
    };
  };

  return { exportGroup, importGroup };
}

// The agents and workflows a routine's runs start, by name.
function startsOf(routine: Routine | undefined): {
  readonly agents: readonly string[];
  readonly workflows: readonly string[];
} {
  const all = [
    ...(routine?.do.kind === "session" ? [routine.do] : []),
    ...(routine?.when ?? []),
  ];

  return {
    agents: all.flatMap(({ agent }) =>
      agent === undefined || builtInAgents.includes(agent) ? [] : [agent],
    ),
    workflows: all.flatMap(({ workflow }) =>
      workflow === undefined ? [] : [workflow],
    ),
  };
}
