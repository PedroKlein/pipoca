import { type Owner, owners } from "@pipoca/plugins";
import type {
  Change,
  Delivered,
  GroupDetail,
  GroupView,
  Proposal,
  RoutineView,
  Run,
  WorkItem,
} from "./model";
import type {
  GroupPause,
  Loaded,
  LoadedGroup,
  RoutinesContext,
  RunRow,
} from "./rows";
import { runView, tally } from "./run-text";
import type { GroupMemory } from "./memory";

// A group's board shows this many pieces of work, each with its newest runs.
const workShown = 50;
const runsPerWork = 5;

export interface Views {
  readonly viewOf: (each: Loaded) => RoutineView;
  readonly runViewOf: (row: RunRow) => Run;
  readonly changesOf: (owner: Owner, name: string) => readonly Change[];
  readonly groupViewOf: (each: LoadedGroup) => GroupView;
  readonly boardOf: (each: LoadedGroup) => GroupDetail;
}

interface ViewSources {
  readonly nextAt: (each: Loaded) => number | undefined;
  readonly runsOfRoutine: (owner: Owner, name: string) => readonly RunRow[];
  readonly membersOf: (owner: Owner, group: string) => readonly Loaded[];
  readonly memoryOf: (owner: Owner, group: string) => GroupMemory;
  readonly pausedOf: (owner: Owner, name: string) => string | null;
  readonly pausedUntilOf: (owner: Owner, name: string) => string | null;
  readonly groupPauseOf: (
    owner: Owner,
    group: string,
  ) => GroupPause | undefined;
  readonly spentToday: (owner: Owner, name: string) => number;
  readonly groupSpentToday: (owner: Owner, group: string) => number;
  readonly proposalsOf: (runId: string) => readonly Proposal[];
  readonly resultsOf: (runId: string) => readonly Delivered[];
}

// Routines, their runs and their groups as the pages show them.
export function routineViews(
  {
    people,
    questions,
    store,
  }: Pick<RoutinesContext, "people" | "questions" | "store">,
  {
    nextAt,
    runsOfRoutine,
    membersOf,
    memoryOf,
    pausedOf,
    pausedUntilOf,
    groupPauseOf,
    spentToday,
    groupSpentToday,
    proposalsOf,
    resultsOf,
  }: ViewSources,
): Views {
  const viewOf = (each: Loaded): RoutineView => {
    const [last] = runsOfRoutine(each.owner, each.name);

    const next = nextAt(each);

    return {
      name: each.name,
      title: each.routine?.title ?? each.name,
      ...(each.group !== undefined && { group: each.group }),
      ...(each.error !== undefined && { error: each.error }),
      paused: pausedOf(each.owner, each.name),
      pausedUntil: pausedUntilOf(each.owner, each.name),
      nextAt: next === undefined ? null : new Date(next).toISOString(),
      lastRun: last === undefined ? null : runView(last),
      ...(each.routine?.output !== undefined && {
        output: Object.keys(each.routine.output),
      }),
    };
  };

  const nameOf = (id: string): string => people.get(id)?.name ?? id;

  const runViewOf = (row: RunRow): Run => ({
    ...runView(row),
    ...(row.dry === 1 && { dryRun: true }),
    ...(row.proposes === 1 && {
      proposes: true,
      proposals: proposalsOf(row.id),
    }),
    ...(row.waiting_since !== null &&
      row.session_id !== null && {
        questions: questions.open(row.session_id).map((open) => ({
          id: open.id,
          prompts: open.questions.map(({ prompt }) => prompt),
          closesAt: open.closesAt,
        })),
        askedFor: (JSON.parse(row.asked_for ?? "[]") as string[]).map(nameOf),
      }),
    ...resultsView(row.id),
  });

  const resultsView = (runId: string) => {
    const delivered = resultsOf(runId);

    return delivered.length === 0 ? {} : { results: delivered };
  };

  const changesOf = (owner: Owner, name: string): readonly Change[] =>
    store
      .all<{
        by_user_id: string | null;
        change: Change["change"];
        changed_at: number;
      }>(
        "select by_user_id, change, changed_at from routines_changes where owner_user_id is ? and name = ? order by changed_at desc, rowid desc",
        owners.toSql(owner),
        name,
      )
      .map((row) => ({
        by: row.by_user_id === null ? null : nameOf(row.by_user_id),
        change: row.change,
        at: new Date(row.changed_at).toISOString(),
      }));

  const groupViewOf = (each: LoadedGroup): GroupView => {
    const pause = groupPauseOf(each.owner, each.name);

    return {
      name: each.name,
      title: each.group?.title ?? each.name,
      ...(each.error !== undefined && { error: each.error }),
      paused: pause?.paused_reason ?? null,
      pausedUntil:
        pause?.paused_until === undefined || pause.paused_until === null
          ? null
          : new Date(pause.paused_until).toISOString(),
      spentToday: groupSpentToday(each.owner, each.name),
    };
  };

  // The group's board (ADR 0075, ADR 0076): its routines, their runs by
  // piece of work, what waits on someone, what each spent today and how
  // often its runs succeed.
  const boardOf = (each: LoadedGroup): GroupDetail => {
    const members = membersOf(each.owner, each.name);

    const rows = members.flatMap((member) =>
      runsOfRoutine(each.owner, member.name).map((row) => ({
        routine: member,
        row,
      })),
    );

    const work = new Map<string, WorkItem & { runs: Run[] }>();

    for (const { routine, row } of rows) {
      const id = `${routine.name}\n${row.key}`;
      const item = work.get(id);

      if (item === undefined) {
        work.set(id, {
          routine: routine.name,
          title: routine.routine?.title ?? routine.name,
          key: row.key,
          runs: [runViewOf(row)],
        });
      } else if (item.runs.length < runsPerWork) {
        item.runs.push(runViewOf(row));
      }
    }

    const costs = members.map((member) => ({
      name: member.name,
      title: member.routine?.title ?? member.name,
      spentToday: spentToday(each.owner, member.name),
      ...tally(runsOfRoutine(each.owner, member.name)),
    }));

    costs.sort((a, b) => a.title.localeCompare(b.title));

    const totals = tally(rows.map(({ row }) => row));

    return {
      ...groupViewOf(each),
      file: each.text,
      ...(each.group !== undefined && { group: each.group }),
      routines: members
        .map(viewOf)
        .sort((a, b) => a.title.localeCompare(b.title)),
      work: [...work.values()]
        .sort((a, b) =>
          (b.runs[0]?.firedAt ?? "").localeCompare(a.runs[0]?.firedAt ?? ""),
        )
        .slice(0, workShown),
      waiting: rows
        .filter(
          ({ row }) => row.outcome === "running" && row.waiting_since !== null,
        )
        .map(({ routine, row }) => ({
          routine: routine.name,
          run: runViewOf(row),
        })),
      costs,
      succeeded: totals.succeeded,
      failed: totals.failed,
      successRate: totals.successRate,
      memory: memoryOf(each.owner, each.name).files(),
    };
  };

  return { viewOf, runViewOf, changesOf, groupViewOf, boardOf };
}
