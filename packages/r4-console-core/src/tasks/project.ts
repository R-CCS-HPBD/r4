/**
 * Store rows → `task.upsert` payloads (plan sections 2.6 and UI-D9).
 *
 * The classic stores (`teams`, `loops`, `umrs-workflow`, the agent runtime,
 * the job rows) are read, never rewritten: each projector is a pure function
 * of one row. Loops, team-ups, workflow runs and jobs are server-owned, so
 * projecting the first fetch after a launch rebuilds the same tree: ids are
 * derived from the server's ids, never from arrival order or a counter.
 *
 * A projector returns payloads, not ops: `seq` belongs to the emitter of the
 * session (`project()`, lane UX-C2). `taskUpsertOps` stamps them for an
 * emitter that has nothing else to interleave; `changedUpserts` drops the
 * payloads a poll repeats.
 *
 * Nothing is invented: a field the row does not carry is left out (no
 * `wakeAt`, the loop rows have no wake time; no `askId`, the emitter of the
 * Ask sets it).
 */

import { type SessionView, tableGet } from "../view/state";
import { type Task, type TaskState, type TaskUpsertOp, VIEW_VERSION } from "../view/types";
import type {
  AgentSource,
  JobSource,
  LoopIterationSource,
  LoopSource,
  TaskSources,
  TeamRoleSource,
  TeamRunSource,
  TeamSource,
  WorkflowSource,
  WorkflowStepSource,
} from "./sources";

/** The fields a projector owns and therefore clears when its row no longer
 * has them: a `null` in a `task.upsert` removes the field (core README, Ops),
 * so a finished run does not keep the step it ran last, and a retried one
 * does not keep its old end time. Fields another emitter sets (`askId`,
 * `wakeAt`, a job's `parentId`) are never cleared from here. */
const OWNED = ["activity", "progress", "endedAt"] as const;
type Owned = (typeof OWNED)[number];

type Payload = TaskUpsertOp["task"];
/** The `task` of a `task.upsert`, with `null` for an owned field to clear. */
export type TaskUpsert = Omit<Payload, Owned> & { [K in Owned]?: Payload[K] | null };

/** Task ids by kind. The prefix keeps a job and a run with the same server
 * id apart, and lets a client map a node back to its store row. */
export const taskIds = {
  agent: (id: string) => `agent:${id}`,
  teamup: (sessionId: string) => `teamup:${sessionId}`,
  /** A TeamService plan run (`team.runs`); its Task kind is `teamup`. */
  teamRun: (runId: string) => `teamrun:${runId}`,
  role: (sessionId: string, role: string) => `role:${sessionId}:${role}`,
  loop: (loopId: string) => `loop:${loopId}`,
  iteration: (loopId: string, n: number) => `iteration:${loopId}:${n}`,
  workflow: (executionId: string) => `workflow:${executionId}`,
  step: (executionId: string, name: string) => `step:${executionId}:${name}`,
  job: (id: string) => `job:${id}`,
} as const;

type Words = Readonly<Record<string, TaskState>>;

/** The status words the stores pass through, as Task states. */
const WORDS: Words = {
  created: "queued",
  planned: "queued",
  pending: "queued",
  queued: "queued",
  idle: "queued",
  planning: "running",
  thinking: "running",
  running: "running",
  in_progress: "running",
  started: "running",
  submitted: "running",
  review: "running",
  waiting: "waiting",
  blocked: "waiting",
  waiting_approval: "waiting",
  paused: "sleeping",
  sleeping: "sleeping",
  completed: "done",
  succeeded: "done",
  success: "done",
  ok: "done",
  done: "done",
  failed: "failed",
  error: "failed",
  cancelled: "stopped",
  canceled: "stopped",
  stopped: "stopped",
  skipped: "stopped",
  denied: "stopped",
};

/** A step that is blocked was never run (`statusForStep` in the TUI's
 * `workflow-graph-projection.ts`); an agent that is blocked waits. */
const STEP_WORDS: Words = { blocked: "stopped" };

/** The words a workflow run is live under: `_NON_TERMINAL` of the TUI's
 * `stores/umrs-workflow.ts`, word for word. Under any other word that store
 * stops polling the run, so the run never changes again. */
const WORKFLOW_LIVE: Words = {
  queued: "queued",
  pending: "queued",
  planned: "queued",
  submitted: "running",
  provisioning: "running",
  running: "running",
  waiting_approval: "waiting",
};

const ENDED: readonly TaskState[] = ["done", "failed", "stopped"];

/** True for a state nothing follows. */
export function taskEnded(state: TaskState): boolean {
  return ENDED.includes(state);
}

function own(words: Words, key: string): TaskState | undefined {
  return Object.hasOwn(words, key) ? words[key] : undefined;
}

/** The Task state of a status word. An unknown word is `fallback`: live for
 * the kinds whose store treats an unknown status as live (loops, by
 * `loopIsLive`; jobs, agents and team-ups keep their last word). A workflow
 * run does not come through here (`workflowState`). */
function stateOf(status: string | undefined, fallback: TaskState, extra: Words = {}): TaskState {
  const word = (status ?? "").toLowerCase();
  return own(extra, word) ?? own(WORDS, word) ?? fallback;
}

/** Epoch milliseconds from an ISO string, epoch seconds or epoch milliseconds.
 * A date-time string without a zone is the client's local time (`Date.parse`):
 * right when the client runs beside the bridge that wrote it, off by the zone
 * difference otherwise (README, "Choices"). */
function ms(value: number | string | null | undefined): number | undefined {
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return value < 1e11 ? Math.round(value * 1000) : value;
}

/** `text` on one line, or undefined when it is empty. */
function line(text: string | null | undefined): string | undefined {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat === "" ? undefined : flat;
}

/** The payload as the JSON an op carries: no undefined keys, and `null`
 * for an owned field the row does not have. */
function clean(task: TaskUpsert): TaskUpsert {
  const cleared = Object.fromEntries(OWNED.map((key) => [key, null]));
  const entries = Object.entries(task).filter(([, value]) => value !== undefined);
  return { ...cleared, ...Object.fromEntries(entries) } as TaskUpsert;
}

/** `endedAt` only for a state nothing follows. */
function endTime(state: TaskState, at: number | undefined): number | undefined {
  return taskEnded(state) ? at : undefined;
}

/** The state of a row under `parent`: nothing is live below something that
 * ended. `closed` is what a row that had not ended becomes. Without this a
 * step left `pending` by a failed run would keep the run among the running
 * work for ever. */
function under(parent: TaskState, state: TaskState, closed: TaskState): TaskState {
  return taskEnded(parent) && !taskEnded(state) ? closed : state;
}

// ── Agents ──────────────────────────────────────────────────────────────────

function agentTitle(agent: AgentSource): string {
  const role = agent.role === "companion" ? undefined : line(agent.role);
  return role ?? line(agent.goal) ?? agent.id;
}

function agentActivity(agent: AgentSource, state: TaskState, title: string): string | undefined {
  if (state === "failed") return line(agent.errorMessage) ?? line(agent.currentTask);
  const goal = line(agent.goal);
  return line(agent.currentTask) ?? (goal === title ? undefined : goal);
}

/** A sub-agent. Its parent is the agent that spawned it; a parent that is
 * not a Task (the session's lead agent) leaves the row at the top level. */
export function projectAgent(agent: AgentSource): TaskUpsert {
  const state = stateOf(agent.state, "running");
  const title = agentTitle(agent);
  return clean({
    id: taskIds.agent(agent.id),
    parentId: agent.parentAgentId ? taskIds.agent(agent.parentAgentId) : undefined,
    kind: "agent",
    title,
    activity: agentActivity(agent, state, title),
    state,
    steerable: false,
    startedAt: ms(agent.createdAt),
    endedAt: endTime(state, ms(agent.updatedAt)),
  });
}

/** Agent rows by the console session that started them (UI-D9: the classic
 * agent store is global). A row without lineage belongs to `fallbackSid`. */
export function agentsBySession(agents: readonly AgentSource[], fallbackSid: string): Map<string, AgentSource[]> {
  const bySession = new Map<string, AgentSource[]>();
  for (const agent of agents) {
    const sid = agent.parentSessionId || fallbackSid;
    bySession.set(sid, [...(bySession.get(sid) ?? []), agent]);
  }
  return bySession;
}

// ── Team-ups ────────────────────────────────────────────────────────────────

/** An idle role of a live team waits for its turn; of an ended team it
 * ended with the team (a failed team stopped it). */
function roleState(role: TeamRoleSource, team: TaskState): TaskState {
  const state = stateOf(role.status, "running");
  if (state !== "queued" || !taskEnded(team)) return state;
  return team === "done" ? "done" : "stopped";
}

function roleActivity(role: TeamRoleSource, state: TaskState): string | undefined {
  const error = state === "failed" ? line(role.errors?.at(-1)) : undefined;
  return error ?? line(role.current_task);
}

function projectRole(team: TeamSource, role: TeamRoleSource, teamState: TaskState): TaskUpsert {
  const state = roleState(role, teamState);
  return clean({
    id: taskIds.role(team.session_id, role.role),
    parentId: taskIds.teamup(team.session_id),
    kind: "role",
    title: role.role,
    activity: roleActivity(role, state),
    state,
    steerable: false,
    endedAt: endTime(state, ms(role.last_action_at)),
  });
}

function iterationProgress(n: number, m: number | null | undefined): { n: number; m: number } | undefined {
  return typeof m === "number" && m > 0 ? { n, m } : undefined;
}

/** A team-up and its roles. Progress is the iteration count: the rows carry
 * no per-role completion. */
export function projectTeam(team: TeamSource): TaskUpsert[] {
  const state = stateOf(team.status, "running");
  const head = clean({
    id: taskIds.teamup(team.session_id),
    kind: "teamup",
    title: team.name || team.session_id,
    state,
    steerable: false,
    progress: iterationProgress(team.iteration, team.max_iterations),
    startedAt: ms(team.started_at ?? team.created_at),
    endedAt: endTime(state, ms(team.updated_at)),
  });
  const roles = Object.values(team.agents ?? {});
  return [head, ...roles.map((role) => projectRole(team, role, state))];
}

/** A TeamService plan run (`team.runs`, ADR-092): a `teamup` Task that
 * carries its run id, so its verbs reach `team.plan_cancel` and
 * `team.plan_result`. The rows carry no start time; `updated_at` ends one. */
export function projectTeamRun(run: TeamRunSource): TaskUpsert {
  const state = stateOf(run.status, "running");
  const error = state === "failed" ? line(run.error) : undefined;
  return clean({
    id: taskIds.teamRun(run.run_id),
    kind: "teamup",
    title: line(run.name) ?? run.run_id,
    activity: error ?? line(run.phase),
    state,
    steerable: false,
    endedAt: endTime(state, ms(run.updated_at)),
    external: { runId: run.run_id },
  });
}

// ── Loops ───────────────────────────────────────────────────────────────────

function iterationActivity(row: LoopIterationSource): string | undefined {
  const phase = line(row.phase);
  const hypothesis = line(row.hypothesis);
  return phase && hypothesis ? `${phase} · ${hypothesis}` : (phase ?? hypothesis);
}

function projectIteration(loop: LoopSource, row: LoopIterationSource, loopState: TaskState): TaskUpsert | null {
  const n = row.iteration_number;
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  return clean({
    id: taskIds.iteration(loop.loop_id, n),
    parentId: taskIds.loop(loop.loop_id),
    kind: "iteration",
    title: `iteration ${n}`,
    activity: iterationActivity(row),
    // An iteration of an ended loop ended with it: its words are phases.
    state: under(loopState, stateOf(row.status, "running"), loopState === "done" ? "done" : "stopped"),
    steerable: false,
  });
}

function byIterationNumber(a: LoopIterationSource, b: LoopIterationSource): number {
  return (a.iteration_number ?? 0) - (b.iteration_number ?? 0);
}

/** A research loop and the iterations its detail lists, oldest first. The
 * iteration rows carry no times; the tree ends them with the loop. */
export function projectLoop(loop: LoopSource): TaskUpsert[] {
  const state = stateOf(loop.status, "running");
  const head = clean({
    id: taskIds.loop(loop.loop_id),
    kind: "loop",
    title: line(loop.research_goal) ?? loop.loop_id,
    activity: line(loop.phase),
    state,
    steerable: false,
    progress: iterationProgress(loop.current_iteration, loop.max_iterations),
    startedAt: ms(loop.started_at),
    endedAt: endTime(state, ms(loop.completed_at)),
  });
  const rows = [...(loop.recent_iterations ?? [])].sort(byIterationNumber);
  const iterations = rows.map((row) => projectIteration(loop, row, state)).filter((task) => task !== null);
  return [head, ...iterations];
}

// ── Workflow runs ───────────────────────────────────────────────────────────

/** The state of a run, and what to say when the status word alone does not
 * give it. The store's rule, not `WORDS`: live only under a `_NON_TERMINAL`
 * word and only while the server still knows the run. */
function workflowState(run: WorkflowSource): { state: TaskState; note?: string } {
  const word = (run.status ?? "").toLowerCase();
  const live = own(WORKFLOW_LIVE, word);
  if (live) return run._stale ? { state: "stopped", note: `gone from the server, last seen ${word}` } : { state: live };
  const known = own(WORDS, word);
  if (known !== undefined && taskEnded(known)) return { state: known };
  return { state: "stopped", note: line(run.status) };
}

function projectStep(run: WorkflowSource, step: WorkflowStepSource, runState: TaskState): TaskUpsert {
  // A step that had not ended when its run did was not run to its end.
  const state = under(runState, stateOf(step.status, "queued", STEP_WORDS), "stopped");
  return clean({
    id: taskIds.step(run.execution_id, step.name),
    parentId: taskIds.workflow(run.execution_id),
    kind: "step",
    title: step.name,
    activity: state === "failed" ? line(step.error) : undefined,
    state,
    steerable: false,
    startedAt: ms(step.started_at),
    endedAt: endTime(state, ms(step.finished_at)),
  });
}

/** Steps done of steps known, and the step that runs now. */
function stepProgress(steps: readonly TaskUpsert[]): { progress?: { n: number; m: number }; activity?: string } {
  if (steps.length === 0) return {};
  const done = steps.filter((step) => step.state === "done").length;
  const current = steps.find((step) => step.state === "running" || step.state === "waiting");
  return { progress: { n: done, m: steps.length }, activity: current?.title };
}

/** A workflow run and its steps, in the order the run lists them. */
export function projectWorkflow(run: WorkflowSource): TaskUpsert[] {
  const { state, note } = workflowState(run);
  const steps = (run.steps ?? []).map((step) => projectStep(run, step, state));
  const now = stepProgress(steps);
  const error = state === "failed" ? line(run.error) : undefined;
  const head = clean({
    id: taskIds.workflow(run.execution_id),
    kind: "workflow",
    title: line(run.workflow_name) ?? run.execution_id,
    state,
    steerable: false,
    progress: now.progress,
    activity: error ?? note ?? now.activity,
    startedAt: ms(run.started_at),
    endedAt: endTime(state, ms(run.finished_at)),
    external: { runId: run.execution_id },
  });
  return [head, ...steps];
}

// ── Jobs ────────────────────────────────────────────────────────────────────

function jobActivity(job: JobSource): string | undefined {
  const reason = line(job.terminalReason) ?? line(job.stateReason);
  const type = line(job.type);
  return type && reason ? `${type} · ${reason}` : (type ?? reason);
}

/** A job row. `parentId` is the Task that submitted it, when the caller
 * knows it (the job rows carry no lineage). */
export function projectJob(job: JobSource, parentId?: string): TaskUpsert {
  const state = stateOf(job.status, "running");
  return clean({
    id: taskIds.job(job.id),
    parentId,
    kind: "job",
    title: job.id,
    activity: jobActivity(job),
    state,
    steerable: false,
    startedAt: ms(job.createdAt),
    endedAt: endTime(state, ms(job.updatedAt)),
    external: { jobId: job.id },
  });
}

// ── All of it ───────────────────────────────────────────────────────────────

function rows<T>(list: readonly T[] | undefined): readonly T[] {
  return list ?? [];
}

/** Every Task the store rows describe, parents before children. */
export function projectTasks(sources: TaskSources): TaskUpsert[] {
  return [
    ...rows(sources.teams).flatMap(projectTeam),
    ...rows(sources.workflows).flatMap(projectWorkflow),
    ...rows(sources.loops).flatMap(projectLoop),
    ...rows(sources.agents).map(projectAgent),
    ...rows(sources.jobs).map((job) => projectJob(job)),
    ...rows(sources.plans).map(projectTeamRun),
  ];
}

/** Equal as JSON; a field to clear (`null`) equals a field the row lacks. */
function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function changes(row: Task | undefined, task: TaskUpsert): boolean {
  if (!row) return true;
  const current = row as unknown as Record<string, unknown>;
  return Object.entries(task).some(([key, value]) => !sameValue(current[key], value));
}

/** The payloads that would change `view`: a poll that returns the same rows
 * emits nothing. Without a view every payload is new. */
export function changedUpserts(view: SessionView | undefined, tasks: readonly TaskUpsert[]): TaskUpsert[] {
  if (!view) return [...tasks];
  return tasks.filter((task) => changes(tableGet(view.tasks, task.id), task));
}

/** `tasks` as `task.upsert` ops of session `sid`, `seq` counting up from
 * `after` + 1. */
export function taskUpsertOps(sid: string, tasks: readonly TaskUpsert[], after: number, at: number): TaskUpsertOp[] {
  // The wire takes `null` for a field to clear; the hand-written op type
  // does not say so yet (a point for the v1 freeze, lane UX-C3).
  return tasks.map((task, index) => ({ v: VIEW_VERSION, sid, seq: after + index + 1, at, op: "task.upsert", task: task as Payload }));
}
