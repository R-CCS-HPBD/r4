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
import { GATE_ACTIVITY, gateActivity } from "./verbs";
import type {
  AgentSource,
  JobSource,
  LoopIterationSource,
  LoopSource,
  PlanAgentSource,
  TaskSources,
  TeamRoleLive,
  TeamRoleSource,
  TeamRunSource,
  TeamSource,
  WorkflowSource,
  WorkflowStepSource,
  PlanStepSource,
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
  /** One agent of a plan run, as its `team_event` lines told it (2026-12-24). */
  planAgent: (runId: string, agent: string) => `${PLAN_AGENT_PREFIX}${runId}:${agent}`,
  role: (sessionId: string, role: string) => `role:${sessionId}:${role}`,
  loop: (loopId: string) => `loop:${loopId}`,
  iteration: (loopId: string, n: number) => `iteration:${loopId}:${n}`,
  workflow: (executionId: string) => `workflow:${executionId}`,
  step: (executionId: string, name: string) => `step:${executionId}:${name}`,
  job: (id: string) => `job:${id}`,
  /** The plan of record of session `sid`: the id of the tree's plan node
   * (`planTaskId`, tree.ts), so the two are one row. */
  record: (sid: string) => `plan:${sid}`,
  /** One step of the plan of record (2026-12-24). */
  recordStep: (sid: string, stepId: string) => `${PLAN_STEP_PREFIX}${sid}:${stepId}`,
} as const;

/** The id prefix of a step of the plan of record: a `step` Task that no
 * workflow run owns (no log, no graph, nothing to stop). */
export const PLAN_STEP_PREFIX = "planstep:";

/** The id prefix of a plan run's agent: an `agent` Task with no child
 * session of its own (a client opens the run for it, not a Thread). */
export const PLAN_AGENT_PREFIX = "planagent:";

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

/** A status word as the screen says it (2026-12-25): the stores spell a
 * stopped Task `cancelled` or `canceled`, and every row says `stopped`. Any
 * other word is as it came. */
export function plainStatus(status: string): string {
  return /^cancell?ed$/iu.test(status.trim()) ? "stopped" : status;
}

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
function roleState(role: TeamRoleSource, team: TaskState, live: TeamRoleLive | undefined): TaskState {
  // While a run goes on, the event's word is newer than the poll's.
  const state = stateOf(live?.status ?? role.status, "running");
  if (state !== "queued" || !taskEnded(team)) return state;
  return team === "done" ? "done" : "stopped";
}

/** What a role does now: its error when it failed, else the last fact a
 * `team_event` carried (2026-12-24, TEAM-2), else the task it was given. */
function roleActivity(role: TeamRoleSource, state: TaskState, live: TeamRoleLive | undefined): string | undefined {
  const error = state === "failed" ? line(role.errors?.at(-1)) : undefined;
  return error ?? line(live?.line) ?? line(role.current_task);
}

function projectRole(team: TeamSource, role: TeamRoleSource, teamState: TaskState): TaskUpsert {
  const live = team.fromEvents?.roles?.[role.role];
  const state = roleState(role, teamState, live);
  return clean({
    id: taskIds.role(team.session_id, role.role),
    parentId: taskIds.teamup(team.session_id),
    kind: "role",
    title: role.role,
    activity: roleActivity(role, state, live),
    state,
    steerable: false,
    endedAt: endTime(state, ms(role.last_action_at)),
  });
}

/** The roles of a team: the rows of its status; before a status was read,
 * the names its list row or its events gave (2026-12-24, TEAM-6: a team
 * that ended before this console started had no role rows at all). */
function teamRoles(team: TeamSource): TeamRoleSource[] {
  const rows = Object.values(team.agents ?? {});
  if (rows.length > 0) return rows;
  const names = new Set([...(team.roles ?? []), ...Object.keys(team.fromEvents?.roles ?? {})]);
  return [...names].map((role) => ({ role, status: "idle" }));
}

/** The live fact of a team row (TEAM-2): the role that thinks and what it
 * last did (`pg: file_write src/fit.py`), else how the last run ended. */
function teamActivity(team: TeamSource, state: TaskState): string | undefined {
  const live = team.fromEvents;
  const active = taskEnded(state) ? undefined : live?.activeRole;
  if (active === undefined) return line(live?.outcome);
  const said = line(live?.roles?.[active]?.line);
  return said === undefined || said === "thinking" ? `${active} thinking` : `${active}: ${said}`;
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
    activity: teamActivity(team, state),
    state,
    steerable: false,
    progress: iterationProgress(team.iteration, team.max_iterations),
    startedAt: ms(team.started_at ?? team.created_at),
    endedAt: endTime(state, ms(team.updated_at)),
  });
  return [head, ...teamRoles(team).map((role) => projectRole(team, role, state))];
}

/** A TeamService plan run (`team.runs`, ADR-092): a `teamup` Task that
 * carries its run id, so its verbs reach `team.plan_cancel` and
 * `team.plan_result`. The rows carry no start time; `updated_at` ends one. */
export function projectTeamRun(run: TeamRunSource): TaskUpsert {
  const state = planRunState(run);
  const error = state === "failed" ? line(run.error) : undefined;
  const counts = planCounts(run);
  return clean({
    id: taskIds.teamRun(run.run_id),
    kind: "teamup",
    title: line(run.name) ?? run.run_id,
    activity: error ?? planActivity(run, counts, state),
    state,
    steerable: false,
    // Answered of started (2026-12-25): an agent that failed is not done.
    progress: counts.started > 0 ? { n: counts.ok, m: counts.started } : undefined,
    startedAt: ms(run.fromEvents?.started_at),
    endedAt: endTime(state, ms(run.updated_at)),
    external: { runId: run.run_id },
  });
}

/** `partial` is a plan run's own end word (some agents answered, some did
 * not): the run is over. The contract has no state for it, so the row's
 * activity starts with the word and `isPartial` reads it (2026-12-25: the
 * row had the tick of a run that did everything). */
const PLAN_WORDS: Words = { partial: "done" };
const PARTIAL = "partial";

/** An ended Task that did only a part of its work: drawn with the warning
 * mark, not the tick. */
export function isPartial(task: Pick<Task, "kind" | "state" | "activity">): boolean {
  return task.kind === "teamup" && task.state === "done" && /^partial(?: · |$)/u.test(task.activity ?? "");
}


function planRunState(run: TeamRunSource): TaskState {
  return stateOf(run.status, "running", PLAN_WORDS);
}

export interface PlanCounts {
  /** Agents started, answered and without an answer (failed or cancelled). */
  started: number;
  ok: number;
  failed: number;
  /** Tokens spent; undefined when neither the row nor an event says. */
  tokens?: number;
}

function agentCount(rows: readonly PlanAgentSource[], statuses: readonly string[]): number {
  return rows.filter((row) => statuses.includes(row.status)).length;
}

function liveTokens(rows: readonly PlanAgentSource[]): number | undefined {
  const spent = rows.map((row) => row.tokens).filter((one): one is number => typeof one === "number");
  return spent.length > 0 ? spent.reduce((sum, one) => sum + one, 0) : undefined;
}

function most(...values: readonly (number | null | undefined)[]): number | undefined {
  const known = values.filter((one): one is number => typeof one === "number");
  return known.length > 0 ? Math.max(...known) : undefined;
}

/** The counts of a plan run (2026-12-24, PRUN-1): the row's (`team.runs`),
 * or what the events of this console add up to when that is more (the
 * events are ahead of the 5 s poll; a console that attached late has the
 * row's). */
export function planCounts(run: TeamRunSource): PlanCounts {
  const rows = run.fromEvents?.agents ?? [];
  return {
    started: most(run.agents?.started, rows.length) ?? 0,
    ok: most(run.agents?.ok, agentCount(rows, ["ok"])) ?? 0,
    failed: most(run.agents?.null, agentCount(rows, ["failed", "cancelled"])) ?? 0,
    tokens: most(run.cost?.tokens, liveTokens(rows)),
  };
}

/** `12.3k tok`: the classic `formatTokens` (`lib/plan-live.ts`). */
export function tokensLabel(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M tok`;
  return tokens >= 1_000 ? `${(tokens / 1_000).toFixed(1)}k tok` : `${tokens} tok`;
}

/** `1 failed · 12.3k tok · executing`: what the classic Work pane's plan
 * row said (`planRowLabel`), in the words of a Task row. The agents done of
 * started are the row's `n/m`. */
function planActivity(run: TeamRunSource, counts: PlanCounts, state: TaskState): string | undefined {
  const parts = [
    (run.status ?? "").toLowerCase() === PARTIAL ? PARTIAL : undefined,
    counts.failed > 0 ? `${counts.failed} failed` : undefined,
    counts.tokens === undefined ? undefined : tokensLabel(counts.tokens),
    taskEnded(state) ? undefined : (line(run.fromEvents?.line) ?? line(run.phase)),
  ];
  return line(parts.filter((part) => part !== undefined).join(" · "));
}

const AGENT_WORDS: Words = { ok: "done" };

function projectPlanAgent(run: TeamRunSource, row: PlanAgentSource, runState: TaskState): TaskUpsert {
  const state = under(runState, stateOf(row.status, "running", AGENT_WORDS), "stopped");
  return clean({
    id: taskIds.planAgent(run.run_id, row.agent),
    parentId: taskIds.teamRun(run.run_id),
    kind: "agent",
    title: row.agent,
    activity: line(row.line),
    state,
    steerable: false,
    startedAt: ms(row.started_at),
    endedAt: endTime(state, ms(row.ended_at ?? run.updated_at)),
  });
}

/** A plan run and the agents its events named (2026-12-24, PRUN-2): each
 * agent is a child Task with its answer's first words, or why it has none. */
export function projectPlanRun(run: TeamRunSource): TaskUpsert[] {
  const head = projectTeamRun(run);
  const state = planRunState(run);
  return [head, ...(run.fromEvents?.agents ?? []).map((row) => projectPlanAgent(run, row, state))];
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

/** `evaluate · 2 findings`: the phase, and the findings so far (2026-12-24,
 * LOOP-1: the totals of `loops.status` were dropped). */
function loopActivity(loop: LoopSource): string | undefined {
  const found = loop.total_findings ?? 0;
  const findings = found > 0 ? `${found} ${found === 1 ? "finding" : "findings"}` : undefined;
  return line([line(loop.phase), findings].filter((part) => part !== undefined).join(" · "));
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
    activity: loopActivity(loop),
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

// `GATE_ACTIVITY` (`verbs.ts`): what a step parked at a manual gate says
// (`waiting_approval`; its row and its run's row; the verbs `approve gate`
// and `reject gate` answer it).

function atGate(step: Pick<WorkflowStepSource, "status">): boolean {
  return (step.status ?? "").toLowerCase() === "waiting_approval";
}

function stepActivity(step: WorkflowStepSource, state: TaskState): string | undefined {
  if (state === "failed") return line(step.error);
  return state === "waiting" && atGate(step) ? GATE_ACTIVITY : undefined;
}

function projectStep(run: WorkflowSource, step: WorkflowStepSource, runState: TaskState): TaskUpsert {
  // A step that had not ended when its run did was not run to its end.
  const state = under(runState, stateOf(step.status, "queued", STEP_WORDS), "stopped");
  return clean({
    id: taskIds.step(run.execution_id, step.name),
    parentId: taskIds.workflow(run.execution_id),
    kind: "step",
    title: step.name,
    activity: stepActivity(step, state),
    state,
    steerable: false,
    startedAt: ms(step.started_at),
    endedAt: endTime(state, ms(step.finished_at)),
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The step rows of a list: objects with a non-empty string `name`. */
function listedSteps(rows: readonly unknown[]): WorkflowStepSource[] {
  return rows.filter((row): row is WorkflowStepSource => isObject(row) && typeof row.name === "string" && row.name !== "");
}

/** The step rows of a map by step name (`results.steps` of some records). */
function mappedSteps(map: Record<string, unknown>): WorkflowStepSource[] {
  return Object.entries(map)
    .filter((entry): entry is [string, Record<string, unknown>] => entry[0] !== "" && isObject(entry[1]))
    .map(([name, row]) => ({ ...row, name }) as WorkflowStepSource);
}

/**
 * The steps of a run: its `steps` list (the live statuses), else
 * `results.steps` as a list or as a map by name, as the run viewer reads
 * them (`dag-model.ts` `recordRows`). 2026-12-24: only `run.steps` was
 * read and `.map` was called on it, so a record with its steps under
 * `results` had no step rows and a map-shaped `steps` threw.
 */
export function workflowSteps(run: WorkflowSource): WorkflowStepSource[] {
  const direct: unknown = run.steps;
  if (Array.isArray(direct)) return listedSteps(direct);
  const fromResults: unknown = run.results?.steps;
  if (Array.isArray(fromResults)) return listedSteps(fromResults);
  const map = isObject(direct) ? direct : isObject(fromResults) ? fromResults : undefined;
  return map === undefined ? [] : mappedSteps(map);
}

function wholeCount(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** Steps done of the run's steps, and the step that runs or waits now. The
 * total is the record's own `steps_total` when it is larger than the steps
 * listed: a record lists a step once it starts, so until 2026-12-24 a
 * 5-step run read `2/3` (audit WJ-09). */
function stepProgress(run: WorkflowSource, steps: readonly TaskUpsert[]): { progress?: { n: number; m: number }; activity?: string } {
  const total = Math.max(steps.length, wholeCount(run.steps_total));
  if (total === 0) return {};
  const done = steps.length > 0 ? steps.filter((step) => step.state === "done").length : Math.min(total, wholeCount(run.steps_done));
  const gate = steps.find((step) => step.activity === GATE_ACTIVITY);
  const current = steps.find((step) => step.state === "running" || step.state === "waiting");
  const activity = gate?.title ? gateActivity(gate.title) : current?.title;
  return { progress: { n: done, m: total }, activity };
}

/** What a run says now. One the server calls `waiting_approval` waits for
 * the user also when its record lists no step at the gate (2026-12-25). */
function runActivity(state: TaskState, activity: string | undefined): string | undefined {
  if (state !== "waiting" || activity?.startsWith(GATE_ACTIVITY)) return activity;
  return GATE_ACTIVITY;
}

/** `name@version` (ADR-113), the bare name from a record without a
 * version, the run id when it names no workflow. */
function workflowTitle(run: WorkflowSource): string {
  const name = line(run.workflow_name);
  const version = line(run.workflow_version);
  if (name === undefined) return run.execution_id;
  return version === undefined ? name : `${name}@${version}`;
}

/** A workflow run and its steps, in the order the run lists them. */
export function projectWorkflow(run: WorkflowSource): TaskUpsert[] {
  const { state, note } = workflowState(run);
  const steps = workflowSteps(run).map((step) => projectStep(run, step, state));
  const now = stepProgress(run, steps);
  const error = state === "failed" ? line(run.error) : undefined;
  const head = clean({
    id: taskIds.workflow(run.execution_id),
    kind: "workflow",
    title: workflowTitle(run),
    state,
    steerable: false,
    progress: now.progress,
    activity: error ?? note ?? runActivity(state, now.activity),
    startedAt: ms(run.started_at),
    endedAt: endTime(state, ms(run.finished_at)),
    external: { runId: run.execution_id },
  });
  return [head, ...steps];
}

// ── Jobs ────────────────────────────────────────────────────────────────────

/** `attempt 2/3`: the attempts made of the attempts allowed, from the
 * second attempt on (a first attempt of a job is not news). */
function attemptText(job: JobSource): string | undefined {
  const made = Array.isArray(job.attempts) ? job.attempts.length : 0;
  const max = wholeCount(job.desired_max_attempts);
  if (made < 2) return undefined;
  return max > 0 ? `attempt ${made}/${max}` : `attempt ${made}`;
}

/** `type · venue · attempt 2/3 · reason` (2026-12-24, audit WJ-08: the
 * row said the type and the reason only). */
function jobActivity(job: JobSource): string | undefined {
  const reason = line(job.terminalReason) ?? line(job.stateReason);
  const parts = [line(job.type), line(job.venue), attemptText(job), reason].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(" · ");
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

// ── The plan of record (2026-12-24, audit TODO-2) ───────────────────────────

const RECORD_ENDED: ReadonlySet<TaskState> = new Set(["done", "failed", "stopped"]);

/** The state of the plan: running while a step is, else waiting for the
 * next one, else how it ended (failed when a step did). */
function recordState(states: readonly TaskState[]): TaskState {
  if (states.includes("running")) return "running";
  if (states.some((state) => !RECORD_ENDED.has(state))) return states.includes("waiting") ? "waiting" : "queued";
  return states.includes("failed") ? "failed" : "done";
}

/** The titles of the steps `step` waits for that are not done. */
function waitsFor(step: PlanStepSource, byId: ReadonlyMap<string, PlanStepSource>): string[] {
  return (step.depends_on ?? [])
    .map((id) => byId.get(id))
    .filter((dep): dep is PlanStepSource => dep !== undefined && stateOf(dep.status ?? undefined, "queued") !== "done")
    .map((dep) => dep.title || dep.id);
}

/** What a step says beside its title: its percent while it is under way,
 * and the unfinished steps it waits for. */
function recordStepActivity(step: PlanStepSource, state: TaskState, byId: ReadonlyMap<string, PlanStepSource>): string | undefined {
  const percent = step.progress ?? 0;
  const under = state === "running" && percent > 0 && percent < 100 ? `${Math.round(percent)}%` : "";
  const waits = RECORD_ENDED.has(state) ? [] : waitsFor(step, byId);
  const said = [under, waits.length === 0 ? "" : `after ${waits.join(", ")}`].filter((part) => part !== "").join(" · ");
  return said === "" ? undefined : said;
}

function recordStep(sid: string, step: PlanStepSource, byId: ReadonlyMap<string, PlanStepSource>): TaskUpsert {
  const state = stateOf(step.status ?? undefined, "queued");
  const parent = step.parent_id != null && byId.has(step.parent_id) ? taskIds.recordStep(sid, step.parent_id) : taskIds.record(sid);
  return clean({
    id: taskIds.recordStep(sid, step.id),
    kind: "step",
    parentId: parent,
    title: step.title || step.id,
    state,
    steerable: false,
    activity: recordStepActivity(step, state, byId),
    // No `startedAt`: a step has only the time it was written into the plan,
    // and a row would count that as time worked (seen in a frame: `16h58m`
    // beside a step nobody had started).
    endedAt: RECORD_ENDED.has(state) ? ms(step.completed_at ?? step.updated_at) : undefined,
  });
}

/**
 * The plan of record of session `sid` as Tasks: the plan node (id
 * `taskIds.record(sid)`, kind `plan`, progress `done/all` over its leaf
 * steps, the step under way as its activity), then one `step` Task per step
 * under its parent step, in the order given. `[]` for a plan with no step.
 */
export function projectRecord(sid: string, steps: readonly PlanStepSource[]): TaskUpsert[] {
  if (steps.length === 0 || sid === "") return [];
  const byId = new Map(steps.map((step) => [step.id, step]));
  const tasks = steps.map((step) => recordStep(sid, step, byId));
  const parents = new Set(steps.map((step) => step.parent_id).filter((id): id is string => id != null && byId.has(id)));
  const leaves = steps.filter((step) => !parents.has(step.id));
  const states = leaves.map((step) => stateOf(step.status ?? undefined, "queued"));
  const now = leaves.find((_, index) => states[index] === "running") ?? leaves.find((_, index) => !RECORD_ENDED.has(states[index] as TaskState));
  const head = clean({
    id: taskIds.record(sid),
    kind: "plan",
    title: "plan",
    state: recordState(states),
    steerable: false,
    progress: { n: states.filter((state) => state === "done").length, m: leaves.length },
    activity: now === undefined ? undefined : now.title || now.id,
  });
  return [head, ...tasks];
}

/** Every Task the store rows describe, parents before children. */
export function projectTasks(sources: TaskSources): TaskUpsert[] {
  return [
    ...rows(sources.teams).flatMap(projectTeam),
    ...rows(sources.workflows).flatMap(projectWorkflow),
    ...rows(sources.loops).flatMap(projectLoop),
    ...rows(sources.agents).map(projectAgent),
    ...rows(sources.jobs).map((job) => projectJob(job)),
    ...rows(sources.plans).flatMap(projectPlanRun),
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
