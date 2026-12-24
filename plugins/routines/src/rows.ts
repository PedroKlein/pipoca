import type { Owner, ServerContext } from "@pipoca/plugins";
import type { routines } from "../plugin";
import type { Group } from "./group";
import type { RunOutcome } from "./model";
import type { Output, Routine, Started } from "./routine";

export type RoutinesContext = Pick<
  ServerContext<typeof routines>,
  | "store"
  | "sessions"
  | "events"
  | "routes"
  | "schedule"
  | "environments"
  | "network"
  | "config"
  | "secrets"
  | "clock"
  | "timer"
  | "signal"
  | "log"
  | "transcript"
  | "actions"
  | "destinations"
  | "checks"
  | "blobs"
  | "people"
  | "questions"
  | "dataDir"
  | "profiles"
>;

export interface Loaded {
  readonly owner: Owner;
  readonly name: string;
  readonly version: string;
  readonly file: string;
  // The group it is in, by its folder's name.
  readonly group?: string;
  // As its runs go, with its group's defaults, and as the file holds it.
  readonly routine?: Routine;
  readonly raw?: Routine;
  readonly error?: string;
}

export interface LoadedGroup {
  readonly owner: Owner;
  readonly name: string;
  // Its group.json as it is on disk.
  readonly text: string;
  readonly group?: Group;
  readonly error?: string;
}

export interface RunRow {
  readonly id: string;
  readonly owner_user_id: string | null;
  readonly name: string;
  readonly fired_at: number;
  readonly cause: string;
  readonly session_id: string | null;
  readonly outcome: RunOutcome;
  readonly reason: string | null;
  readonly ended_at: number | null;
  readonly key: string;
  // The events the run was started or sent with, as JSON.
  readonly events: string | null;
  readonly inputs: string | null;
  // The agent or workflow its trigger starts in place of the routine's.
  readonly agent: string | null;
  readonly workflow: string | null;
  // 0 for a firing, and then the retry it is.
  readonly attempt: number;
  // When it last started running, which its time limit counts from.
  readonly running_since: number | null;
  // Its Session's branch, which a pull request it opens comes from.
  readonly branch: string | null;
  // 1 when its git can't push and it proposes what it writes outside.
  readonly proposes: number;
  // 1 for a dry run, whose proposals are shown and never applied.
  readonly dry: number;
  // Since when it waits for a person, and how long it ran before.
  readonly waiting_since: number | null;
  readonly ran_ms: number;
  readonly priced_lines: number;
  // Who its questions are for, by id, as JSON.
  readonly asked_for: string | null;
  // How its agent asked to end it while an approval was still to come.
  readonly ending: string | null;
  // How deep in a chain of runs it is, and the output it ended with.
  readonly depth: number;
  readonly output: string | null;
  // The coordinator's run that started it, what it asked for as a
  // StartRequest, and the question its start waits on.
  readonly parent_id: string | null;
  readonly started: string | null;
  readonly start_question: string | null;
}

// What a coordinator's start_run asks for (ADR 0075).
export interface StartRequest extends Started {
  readonly prompt?: string | undefined;
  readonly workspace?: Workspace | undefined;
  readonly key: string;
  readonly inputs?: Readonly<Record<string, string | number | boolean>>;
}

// A group's run as its coordinator's list_runs shows it.
export interface GroupRun {
  readonly id: string;
  readonly routine: string;
  readonly key: string;
  readonly cause: string;
  readonly outcome: RunOutcome;
  readonly summary: string | null;
  readonly output?: Output;
  readonly agent?: string;
  readonly workflow?: string;
  readonly firedAt: string;
}

export interface GroupPause {
  readonly paused_reason: string | null;
  readonly paused_until: number | null;
}

export type Workspace = Extract<
  Routine["do"],
  { kind: "session" }
>["workspace"];
