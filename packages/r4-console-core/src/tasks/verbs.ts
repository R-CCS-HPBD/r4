/**
 * The verbs of a Task (plan section 2.6, "Verbs"): one client-side table
 * keyed by `(kind, state, steerable)`. Verbs are not in the view contract
 * (section 3.1); `.` opens this list for the focused node and the footer
 * shows the same list.
 *
 * The table names a verb only where the classic shell already has a way to
 * do it. Checked 2026-11-26 against `packages/r4-tui-v3/src` and the bridge
 * (`r4/src/r4/companion/ui/bridge_server.py`):
 *
 * | Kind | What exists | Hence |
 * |---|---|---|
 * | teamup | `teamup.cancel`, `.pause`, `.resume`, `.run` (the next iteration), `.report`, `.logs` | stop, pause, resume, run (live or sleeping), report (every phase), logs |
 * | teamup plan run (`external.runId`, from `team.runs`) | `team.plan_cancel`, `team.plan_result` | stop (live), logs |
 * | loop | `loops.stop`, `.pause`, `.resume` (`/loop pause <id>`), the loop detail | stop, pause, resume, logs |
 * | workflow | `workflow.cancel`, `workflow.detail`, `traces.execution`, the DAG view | stop, logs, traces, open DAG. No retry: the shell can only trigger a new run |
 * | job | cancel, retry and logs of the job rows (`infra.cancel`, `infra.retry`, `infra.logs`) | stop, retry, logs |
 * | step | `traces.job`, the step log; no RPC cancels a step | logs, traces; stop only through the job it carries |
 * | agent, role | the read-only child inspector; no RPC cancels a sub-agent or one role | logs; stop, pause, resume only on a steering venue (`session.venue_stop`, `_pause`, `_resume`) or through the job it carries |
 * | iteration | the loop detail | logs |
 *
 * `diff` is a verb id of the plan and has a label here, but no row offers
 * it: the shell has one diff, of the whole workspace (`lib/git-changes.ts`),
 * and none of what one Task changed. It joins a row when a Task can name its
 * own changes (a `diff` artifact). `retry` of a workflow run needs a new RPC.
 *
 * Wiring a verb to its RPC or owner route is the client's part (lane UX-S4);
 * this table decides what is offered.
 *
 * 2026-12-04 (shell2 parity, lane L5): a team-up row gains `run` (the next
 * iteration, `teamup.run`) and `report` (`teamup.report`), the classic Team
 * detail's `r` and `o`. `tailor` and opening one role's agent stay typed
 * (`/teamup tailor <sid>`): they take arguments a menu cannot ask for. A
 * TeamService plan run (`team.runs`) is a `teamup` Task carrying
 * `external.runId`: it can be stopped (`team.plan_cancel`) and read, not
 * paused or stepped.
 */

import type { Task, TaskState } from "../view/types";

export const VERB_IDS = ["stop", "pause", "resume", "run", "retry", "report", "logs", "traces", "dag", "diff", "copy_id"] as const;
export type VerbId = (typeof VERB_IDS)[number];

export interface Verb {
  id: VerbId;
  label: string;
}

/** What a verb table distinguishes in a state. */
export type Phase = "active" | "sleeping" | "done" | "ended";

const PHASE: Readonly<Record<TaskState, Phase>> = {
  queued: "active",
  running: "active",
  waiting: "active",
  sleeping: "sleeping",
  done: "done",
  failed: "ended",
  stopped: "ended",
};

type Row = Readonly<Record<Phase, readonly VerbId[]>>;

const LOGS: Row = { active: ["logs"], sleeping: ["logs"], done: ["logs"], ended: ["logs"] };
const PAUSABLE: Row = { active: ["stop", "pause", "logs"], sleeping: ["stop", "resume", "logs"], done: ["logs"], ended: ["logs"] };
const TRACED: Row = { active: ["logs", "traces"], sleeping: ["logs", "traces"], done: ["logs", "traces"], ended: ["logs", "traces"] };
/** A team-up: pausable, steps one iteration at a time, reports at any phase. */
const TEAMUP: Row = {
  active: ["stop", "pause", "run", "report", "logs"],
  sleeping: ["stop", "resume", "run", "report", "logs"],
  done: ["report", "logs"],
  ended: ["report", "logs"],
};
/** A TeamService plan run (a `teamup` Task with `external.runId`). */
const PLAN_RUN: Row = { active: ["stop", "logs"], sleeping: ["stop", "logs"], done: ["logs"], ended: ["logs"] };

/** Kind → phase → verbs, in menu order. `copy_id` is added to every list. */
const TABLE: Readonly<Record<string, Row>> = {
  agent: LOGS,
  role: LOGS,
  teamup: TEAMUP,
  loop: PAUSABLE,
  iteration: LOGS,
  workflow: {
    active: ["stop", "logs", "traces", "dag"],
    sleeping: ["stop", "logs", "traces", "dag"],
    done: ["logs", "traces", "dag"],
    ended: ["logs", "traces", "dag"],
  },
  step: TRACED,
  job: { active: ["stop", "logs"], sleeping: ["stop", "logs"], done: ["logs"], ended: ["retry", "logs"] },
};

/** The kinds a steering venue can stop, pause and resume. */
const STEERED_KINDS = ["agent", "role"];
/** The kinds with no stop of their own that stop through the job they carry
 * (`external.jobId`): the job can be cancelled. */
const JOB_STOPPED_KINDS = ["agent", "role", "step"];
const STEER: Readonly<Record<Phase, VerbId | undefined>> = {
  active: "pause",
  sleeping: "resume",
  done: undefined,
  ended: undefined,
};

const LABELS: Readonly<Record<VerbId, string>> = {
  stop: "stop",
  pause: "pause",
  resume: "resume",
  run: "run iteration",
  retry: "retry",
  report: "report",
  logs: "logs",
  traces: "traces",
  dag: "open DAG",
  diff: "diff",
  copy_id: "copy id",
};

export type VerbTask = Pick<Task, "kind" | "state" | "steerable" | "external">;

/** The phase of a state: what the verb table keys on. */
export function verbPhase(state: TaskState): Phase {
  return PHASE[state];
}

/** The verbs a live Task gets from what it carries, not from its kind: stop
 * and pause or resume on a steering venue, stop through its job. */
function carriedVerbs(task: VerbTask, phase: Phase): VerbId[] {
  const steer = task.steerable && STEERED_KINDS.includes(task.kind) ? STEER[phase] : undefined;
  if (steer) return ["stop", steer];
  const viaJob = STEER[phase] !== undefined && task.external?.jobId !== undefined && JOB_STOPPED_KINDS.includes(task.kind);
  return viaJob ? ["stop"] : [];
}

/** The verb row of a Task: a plan run has its own; else its kind's. */
function rowOf(task: VerbTask): Row | undefined {
  if (task.kind === "teamup" && task.external?.runId !== undefined) return PLAN_RUN;
  return Object.hasOwn(TABLE, task.kind) ? TABLE[task.kind] : undefined;
}

/** The verb ids of a Task, in menu order. A kind this client does not know
 * can only be copied. */
export function taskVerbIds(task: VerbTask): VerbId[] {
  const row = rowOf(task);
  if (!row) return ["copy_id"];
  const phase = verbPhase(task.state);
  return [...carriedVerbs(task, phase), ...row[phase], "copy_id"];
}

function label(id: VerbId, task: VerbTask): string {
  if (id !== "copy_id") return LABELS[id];
  if (task.external?.jobId) return "copy job id";
  return task.external?.runId ? "copy run id" : LABELS.copy_id;
}

/** The `.` menu of a Task. */
export function taskVerbs(task: VerbTask): Verb[] {
  return taskVerbIds(task).map((id) => ({ id, label: label(id, task) }));
}

/** The footer form of the menu: `stop · logs · traces · copy job id`. */
export function verbLine(verbs: readonly Verb[]): string {
  return verbs.map((verb) => verb.label).join(" · ");
}
