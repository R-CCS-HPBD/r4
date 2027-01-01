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
 * | teamup | `teamup.cancel`, `.pause`, `.resume`, `.run` (the next iteration), `.report`, `.logs`, `.tailor` | stop, pause, resume, run, tailor (live or sleeping), report (every phase), logs |
 * | teamup plan run (`external.runId`, from `team.runs`) | `team.plan_cancel`, `team.plan_result` | stop (live), logs |
 * | loop | `loops.stop`, `.pause`, `.resume` (`/loop pause <id>`), the loop detail | stop, pause, resume, logs |
 * | workflow | `workflow.cancel`, `workflow.detail`, `workflow.logs`, `traces.execution`, `workflow.results`, the DAG view | stop, logs, traces, open DAG, results (2026-12-24). No retry: the shell can only trigger a new run |
 * | job | the companion's `/job cancel <id>` and `/job retry <id>`, and the job viewer (`get_job`, `traces.job`); corrected 2026-12-24: this row named `infra.cancel`, `infra.retry`, `infra.logs`, which the client does not send | stop, retry, logs |
 * | step | `traces.execution` (the step's rows), `workflow.logs { step }`, `workflow.approve_gate`; no RPC cancels a step | logs, traces; approve gate and reject gate while it (or its run, 2026-12-25) waits at a manual gate; stop only through the job it carries |
 * | agent, role | the read-only child inspector; no RPC cancels a sub-agent or one role; `teamup.spawn_agent_session` opens a role's own session | logs; talk (a role); stop, pause, resume only on a steering venue (`session.venue_stop`, `_pause`, `_resume`) or through the job it carries |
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
 * detail's `r` and `o`. A TeamService plan run (`team.runs`) is a `teamup`
 * Task carrying `external.runId`: it can be stopped (`team.plan_cancel`)
 * and read, not paused or stepped.
 *
 * 2026-12-24 (next-shell parity, audit TEAM-8, TEAM-9): a live team-up
 * gains `tailor` (`teamup.tailor { session_id }`, the classic `T`) and a
 * role gains `talk` (`teamup.spawn_agent_session { session_id, role }`: the
 * role's own session, the classic Enter on a role). The note that stood
 * here said both "take arguments a menu cannot ask for"; neither does: the
 * team's id and the role's name are the row's own.
 *
 * 2026-12-25: every menu has the order of `VERB_IDS`: what reads first,
 * then the gate's answers, then what changes the work, `stop` last before
 * the copy. A menu opens on its first row, so `. Enter` used to be a stop.
 * A workflow run parked at a manual gate has `approve` and `reject` too,
 * naming the step.
 */

import type { Task, TaskState } from "../view/types";

/** Every verb, in the order a menu lists them (2026-12-25). `report` stands
 * after `run`: an earlier label takes its first letter, and `r` runs. */
export const VERB_IDS = ["logs", "details", "events", "traces", "dag", "results", "diff", "approve", "reject", "talk", "run", "report", "tailor", "pause", "resume", "retry", "stop", "copy_id"] as const;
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
/** A sub-agent (2026-12-25, audit AGENT-1, AGENT-2): its facts and its raw
 * event log, at any phase. */
const AGENT: Row = { active: ["logs", "details", "events"], sleeping: ["logs", "details", "events"], done: ["logs", "details", "events"], ended: ["logs", "details", "events"] };
const PAUSABLE: Row = { active: ["stop", "pause", "logs"], sleeping: ["stop", "resume", "logs"], done: ["logs"], ended: ["logs"] };
const TRACED: Row = { active: ["logs", "traces"], sleeping: ["logs", "traces"], done: ["logs", "traces"], ended: ["logs", "traces"] };
/** A team-up: pausable, steps one iteration at a time, reports at any phase. */
const TEAMUP: Row = {
  active: ["stop", "pause", "run", "report", "logs", "tailor"],
  sleeping: ["stop", "resume", "run", "report", "logs", "tailor"],
  done: ["report", "logs"],
  ended: ["report", "logs"],
};
/** A role of a team-up: its own session to talk to, at any phase. */
const ROLE: Row = { active: ["logs", "talk"], sleeping: ["logs", "talk"], done: ["logs", "talk"], ended: ["logs", "talk"] };
/** A TeamService plan run (a `teamup` Task with `external.runId`). */
const PLAN_RUN: Row = { active: ["stop", "logs"], sleeping: ["stop", "logs"], done: ["logs"], ended: ["logs"] };

/** Kind → phase → verbs. `copy_id` is added to every list; `VERB_IDS` gives
 * the order. */
const TABLE: Readonly<Record<string, Row>> = {
  agent: AGENT,
  role: ROLE,
  teamup: TEAMUP,
  loop: PAUSABLE,
  iteration: LOGS,
  // 2026-12-24 (audit WJ-03): `results` at every phase (a live run may
  // have partial outputs; a failed one what its finished steps wrote).
  workflow: {
    active: ["stop", "logs", "traces", "dag", "results"],
    sleeping: ["stop", "logs", "traces", "dag", "results"],
    done: ["logs", "traces", "dag", "results"],
    ended: ["logs", "traces", "dag", "results"],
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
  dag: "graph",
  diff: "diff",
  copy_id: "copy id",
  tailor: "tailor prompts",
  talk: "talk to this role",
  results: "results",
  approve: "approve gate",
  reject: "reject gate",
  details: "details",
  events: "raw events",
};

export type VerbTask = Pick<Task, "kind" | "state" | "steerable" | "external"> & { id?: string } & Partial<Pick<Task, "activity">>;

/** What a step parked at a manual gate says in its row (`waiting_approval`;
 * `project.ts` writes it, `gateVerbs` reads it). */
export const GATE_ACTIVITY = "waiting for approval";

/** Between `GATE_ACTIVITY` and the step's name on the run's own row. */
const GATE_AT = " at ";

/** What a run says while its step `step` is parked at a manual gate. */
export function gateActivity(step: string): string {
  return `${GATE_ACTIVITY}${GATE_AT}${step}`;
}

/** A workflow run parked at a manual gate (2026-12-25): nothing moves until
 * the user answers, so it counts as `needs you` though it is no Ask. */
export function runAtGate(task: Pick<Task, "kind" | "state" | "activity">): boolean {
  return task.kind === "workflow" && STEER[PHASE[task.state]] !== undefined && task.activity?.startsWith(GATE_ACTIVITY) === true;
}

/** The step a run parked at a gate waits at; undefined when its row does
 * not name one. */
export function runGateStep(task: Pick<Task, "kind" | "state" | "activity">): string | undefined {
  if (!runAtGate(task)) return undefined;
  return task.activity?.slice(GATE_ACTIVITY.length + GATE_AT.length) || undefined;
}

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
  // A step of the plan of record (2026-12-24, TODO-2) is no workflow step:
  // it has no log, no trace and no job. Its id can be copied.
  if (task.id?.startsWith("planstep:")) return undefined;
  // An agent of a plan run has no session of its own: no facts, no events.
  if (task.id?.startsWith("planagent:")) return LOGS;
  return Object.hasOwn(TABLE, task.kind) ? TABLE[task.kind] : undefined;
}

/** A step parked at a manual gate (`tasks/project.ts` marks its row
 * `GATE_ACTIVITY`) can be approved or rejected (`workflow.approve_gate`).
 * 2026-12-24, audit WJ-04: the row said `waiting` and offered no way to
 * answer. A step that waits for another reason has no such verb. The run's
 * own row has them too when it names the step (2026-12-25). */
function gateVerbs(task: VerbTask): VerbId[] {
  const step = task.kind === "step" && task.state === "waiting" && task.activity === GATE_ACTIVITY;
  return step || runGateStep(task) !== undefined ? ["approve", "reject"] : [];
}

/** The verb ids of a Task, in menu order. A kind this client does not know
 * can only be copied. */
export function taskVerbIds(task: VerbTask): VerbId[] {
  const row = rowOf(task);
  if (!row) return ["copy_id"];
  const phase = verbPhase(task.state);
  const offered = new Set<VerbId>([...gateVerbs(task), ...carriedVerbs(task, phase), ...row[phase], "copy_id"]);
  return VERB_IDS.filter((id) => offered.has(id));
}

/** `approve gate train` on a run: its row is not the step's. */
function gateLabel(id: VerbId, task: VerbTask): string {
  const step = id === "approve" || id === "reject" ? runGateStep(task) : undefined;
  return step === undefined ? LABELS[id] : `${LABELS[id]} ${step}`;
}

function label(id: VerbId, task: VerbTask): string {
  if (id !== "copy_id") return gateLabel(id, task);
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
