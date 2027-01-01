/**
 * Background work of the rich fixture (lane UX-F1): one four-role team-up,
 * one four-step workflow execution and the reviewer sub-agent's own session.
 * Result shapes are the bridge contract's (src/bridge/rpc-types.gen.ts);
 * team_event lines are bridge_server._emit_team_event / _emit_team_activity.
 *
 * R4_PTY_FIXTURE_RICH=1 puts the team and the workflow in the listings. The
 * reads by id answer always, as a real bridge answers a known id.
 */

import type { EventLogRow, RpcResult, TeamupAgentRow } from "../../../src/bridge/rpc-types.gen";
import { RICH_AGENT } from "./rich";
import { runsListRows } from "./runs";
import { emit, nowIso, SESSION_ID, sleep } from "./wire-out";

type Json = Record<string, unknown>;

export const RICH = process.env.R4_PTY_FIXTURE_RICH === "1";

// ── the team-up: the HPC preset's four roles (teamup/roles.py) ────────────

export const FX_TEAM_ID = "fxteam-0001";
const TEAM_NAME = "fx-residual-team";
const ROLES = ["pm", "se", "pg", "cd"] as const;
type Role = (typeof ROLES)[number];
const MAX_ITERATIONS = 3;

/** Exported 2026-12-24 for `teams.ts` (R4_PTY_FIXTURE_TEAMS: pause, resume, cancel). */
export const team = {
  status: "created",
  iteration: 0,
  running: false,
  agents: Object.fromEntries(ROLES.map((role) => [role, "idle"])) as Record<Role, string>,
  errors: { pm: [], se: [], pg: [], cd: [] } as Record<Role, string[]>,
};

const ROLE_TASK: Record<Role, string> = {
  pm: "plan the residual study",
  se: "watch the fit job",
  pg: "write the per-station fit",
  cd: "lint the fit module",
};

function agentRow(role: Role): TeamupAgentRow {
  return {
    role,
    status: team.agents[role],
    current_task: ROLE_TASK[role],
    last_action_at: nowIso(),
    errors: team.errors[role],
    messages_sent: team.iteration,
    messages_received: team.iteration,
    prompt: `You are the ${role.toUpperCase()} of ${TEAM_NAME}.`,
    prompt_source: "default",
    model: "fixture-model",
  };
}

function teamupList(): RpcResult<"teamup.list"> {
  const row = {
    session_id: FX_TEAM_ID,
    name: TEAM_NAME,
    status: team.status,
    iteration: team.iteration,
    updated_at: nowIso(),
    project_id: null,
    roles: [...ROLES],
    max_iterations: MAX_ITERATIONS,
  };
  return { sessions: [row], count: 1 };
}

function requireTeam(params: Json): void {
  const id = String(params.session_id ?? "");
  if (id !== FX_TEAM_ID) throw new Error(`Session not found: ${id}`);
}

function teamupStatus(params: Json): RpcResult<"teamup.status"> {
  requireTeam(params);
  return {
    session_id: FX_TEAM_ID,
    name: TEAM_NAME,
    crew_pack: "hpc",
    status: team.status,
    iteration: team.iteration,
    max_iterations: MAX_ITERATIONS,
    agents: Object.fromEntries(ROLES.map((role) => [role, agentRow(role)])),
    current_sota: null,
    started_at: nowIso(),
    updated_at: nowIso(),
  };
}

function teamEvent(kind: string, fields: Json = {}): void {
  const base = { session_id: FX_TEAM_ID, session_name: TEAM_NAME, kind, iteration: team.iteration };
  const bounds = kind === "agent_activity" ? {} : { max_iterations: MAX_ITERATIONS };
  emit({ team_event: { ...base, ...bounds, ...fields, emitted_at: nowIso() } });
}

function setStatus(role: Role, status: string): void {
  team.agents[role] = status;
  teamEvent("agent_status", { role, status });
}

/** One role's work fact (teamup/role_agent.py RoleActivityEvent). */
function activity(role: Role, kind: string, name: string, preview: string, status = "", durationMs: number | null = null): void {
  teamEvent("agent_activity", { role, activity_kind: kind, name, status, preview, duration_ms: durationMs });
}

interface RoleTurn {
  role: Role;
  tool: string;
  args: string;
  result: string;
  message: string;
  error?: string;
}

const ROLE_TURNS: RoleTurn[] = [
  { role: "pm", tool: "file_read", args: '{"path": "data/picks.csv"}', result: "40 lines", message: "Plan: fit per station, then review the residuals." },
  { role: "se", tool: "job_status", args: '{"job_id": "fx-job-1"}', result: "running on fx-node-01", message: "The fit job runs on fx-node-01, 3 of 39 stations done." },
  { role: "pg", tool: "file_write", args: '{"path": "src/fit.py"}', result: "Wrote src/fit.py (48 lines)", message: "The per-station fit is in src/fit.py." },
  { role: "cd", tool: "shell_exec", args: '{"command": "ruff check src"}', result: "", message: "", error: "lint timed out after 60s" },
];

async function roleTurn(turn: RoleTurn): Promise<void> {
  setStatus(turn.role, "thinking");
  await sleep(200);
  activity(turn.role, "tool_call", turn.tool, turn.args);
  await sleep(300);
  if (turn.error) {
    activity(turn.role, "tool_result", "", turn.error, "error", 60_000);
    team.errors[turn.role] = [turn.error];
    return setStatus(turn.role, "error");
  }
  activity(turn.role, "tool_result", "", turn.result, "done", 300);
  teamEvent("agent_message", { role: turn.role, preview: turn.message });
  setStatus(turn.role, "idle");
}

/** bridge_server._teamup_iteration_thread: the events of one iteration. */
async function runIteration(): Promise<void> {
  // Yield first: teamup.run's reply goes out before the first event.
  await sleep(0);
  await sleep(100);
  team.iteration += 1;
  teamEvent("iteration_started");
  for (const turn of ROLE_TURNS) await roleTurn(turn);
  teamEvent("iteration_complete");
  const errors = ROLES.filter((role) => team.errors[role].length > 0).map((role) => ({ role, error: team.errors[role][0]! }));
  team.running = false;
  teamEvent("run_finished", { status: team.status, continued: true, errors });
}

function teamupRun(params: Json): RpcResult<"teamup.run"> {
  requireTeam(params);
  if (team.running) throw new Error("teamup.busy: an iteration is already running");
  team.running = true;
  team.status = "running";
  void runIteration();
  return { ok: true, session_id: FX_TEAM_ID, started: true, expected_iteration: team.iteration + 1, status: team.status };
}

// ── the workflow: four steps, one moving forward per detail read ──────────

export const RICH_EXECUTION_ID = "fxwf-run-0004";
export const RICH_WORKFLOW = "fx-residuals";
const STEPS = ["pick", "fit", "review", "report"];
const STARTED_AT = 1763942400;

let detailReads = 0;

/** UMRS's step words (workflow_runner.py set_step). */
function stepStatus(index: number, done: number): string {
  if (index < done) return "succeeded";
  return index === done ? "running" : "pending";
}

/** With R4_PTY_FIXTURE_WORK=1 a step finishes every `WORK_STEP_MS` from the
 * first read, not on every read: shell2 polls the detail on its own, so a
 * per-read clock ends the run before a journey can look at it. */
const WORK_STEP_MS = 4_000;
let firstReadAt = 0;

function stepsDone(): number {
  if (process.env.R4_PTY_FIXTURE_WORK !== "1") return Math.min(detailReads, STEPS.length);
  if (firstReadAt === 0) firstReadAt = Date.now();
  return Math.min(Math.floor((Date.now() - firstReadAt) / WORK_STEP_MS), STEPS.length);
}

function richWorkflowDetail(): RpcResult<"workflow.detail"> {
  const done = stepsDone();
  detailReads += 1;
  const finished = done === STEPS.length;
  return {
    execution: {
      execution_id: RICH_EXECUTION_ID,
      workflow_name: RICH_WORKFLOW,
      status: finished ? "completed" : "running",
      started_at: STARTED_AT,
      finished_at: finished ? STARTED_AT + 840 : null,
      steps: STEPS.map((name, index) => ({ name, status: stepStatus(index, done) })),
    },
  };
}

function richWorkflowPackage(): RpcResult<"workflow.package"> {
  return {
    workflow_name: RICH_WORKFLOW,
    steps: [
      { name: "pick" },
      { name: "fit", depends_on: ["pick"] },
      { name: "review", depends_on: ["fit"] },
      { name: "report", depends_on: ["fit", "review"] },
    ],
  };
}

/** The rich execution's detail, or null for any other id. */
export function richDetail(params: Json): RpcResult<"workflow.detail"> | null {
  return String(params.execution_id ?? "") === RICH_EXECUTION_ID ? richWorkflowDetail() : null;
}

/** The rich workflow's definition, or null for any other name. */
export function richPackage(params: Json): RpcResult<"workflow.package"> | null {
  return String(params.workflow_name ?? "") === RICH_WORKFLOW ? richWorkflowPackage() : null;
}

function workflowList(): RpcResult<"workflow.list"> {
  if (!RICH) return { workflows: [], count: 0 };
  const row = {
    workflow_name: RICH_WORKFLOW,
    name: RICH_WORKFLOW,
    description: "Pick, fit, review and report travel-time residuals (fixture).",
    tags: ["fixture"],
    scope: "project",
    owner: "fixture",
    shared: false,
    access: ["run"],
    version: "1.0.0",
  };
  return { workflows: [row], count: 1 };
}

// ── the reviewer sub-agent's session (ui/subagent_bridge.py) ──────────────

interface ChildEvent {
  type: string;
  message: string;
  data: Json;
}

const CHILD_READ = { name: "file_read", tool_call_id: "call_fxc_01" };

const CHILD_EVENTS: ChildEvent[] = [
  { type: "session_start", message: "Subagent started", data: { execution_kind: "async" } },
  { type: "tool_call", message: "Calling tool: file_read", data: { ...CHILD_READ, arguments: '{"path": "fit_out/residuals.csv"}' } },
  { type: "tool_result", message: "station,residual_s", data: { ...CHILD_READ, result: "station,residual_s\nST01,0.18", result_truncated: false, result_chars: 28 } },
  { type: "response_done", message: RICH_AGENT.result, data: {} },
  { type: "session_end", message: "Subagent completed", data: { status: "completed" } },
];

const CHILD_LINEAGE = {
  agent_id: RICH_AGENT.agentId,
  child_session_id: RICH_AGENT.childSessionId,
  parent_agent_id: RICH_AGENT.parentAgentId,
  subagent_turn: 0,
};

function childRow(event: ChildEvent, index: number): EventLogRow {
  const isTool = event.type.startsWith("tool_");
  return {
    id: index + 1,
    session_id: RICH_AGENT.childSessionId,
    event_type: event.type,
    timestamp: nowIso(),
    message: event.message,
    data: { ...CHILD_LINEAGE, parent_session_id: SESSION_ID, ...event.data },
    tool_name: isTool ? String(event.data.name) : null,
    tool_status: null,
    tool_duration_ms: null,
    agent_id: RICH_AGENT.agentId,
    parent_agent_id: RICH_AGENT.parentAgentId,
    task_id: null,
    progress_pct: null,
    intent: null,
    rationale: null,
  };
}

function childSession(): RpcResult<"inspect_subagent">["session"] {
  return {
    id: RICH_AGENT.childSessionId,
    name: `subagent ${RICH_AGENT.agentId}`,
    created_at: nowIso(),
    updated_at: nowIso(),
    model: RICH_AGENT.model,
    session_kind: "subagent",
    parent_session_id: SESSION_ID,
    parent_agent_id: RICH_AGENT.parentAgentId,
    agent_id: RICH_AGENT.agentId,
    task: RICH_AGENT.task,
    system_prompt: "You are a sub-agent. Be concise. Return only results.",
    declared_tools: null,
    execution_kind: "async",
    status: "completed",
    started_at: nowIso(),
    ended_at: nowIso(),
    terminal_error: "",
    follow_up_count: 0,
    venue: "local",
    event_log_error: "",
    messages: [
      { role: "user", content: RICH_AGENT.task },
      { role: "assistant", content: RICH_AGENT.result },
    ],
  };
}

/** inspect_subagent {session_id, after_id, limit}: one EventLog page. */
function inspectSubagent(params: Json): RpcResult<"inspect_subagent"> {
  const id = String(params.session_id ?? "");
  if (id !== RICH_AGENT.childSessionId) throw new Error(`subagent session not found: ${id}`);
  const after = Number(params.after_id ?? 0);
  const rows = CHILD_EVENTS.map(childRow).filter((row) => row.id > after);
  return {
    session: childSession(),
    session_id: id,
    events: rows,
    next_after_id: rows.length > 0 ? rows[rows.length - 1]!.id : after,
    has_more: false,
    total_events: CHILD_EVENTS.length,
    limit: Number(params.limit ?? 100),
    read_only: true,
    resumable: false,
    event_payload_cap: 8_000,
    event_payloads_may_be_abridged: true,
    source: "local",
    remote_available: false,
    remote_reason: "",
  };
}

/** The team verbs exist only in a rich run: without them a plain fixture
 * answers `unknown method`, as it did before this lane. */
export const TEAM_HANDLERS: Record<string, (params: Json) => unknown> = {
  "teamup.list": teamupList,
  "teamup.status": teamupStatus,
  "teamup.run": teamupRun,
};

// ── R4_PTY_FIXTURE_WORK=1: the owner inventories shell2 polls (lane L5) ──
//
// shell2 learns of runs, jobs and plan runs from the owner lists (the
// classic shell from the stream). With WORK set the fixture lists the rich
// execution, one running UMRS job and one plan run, and answers the reads by
// id the shell2 viewers make. Without it nothing here is mounted, so the
// classic journeys see the bridge they always saw.

export const WORK = process.env.R4_PTY_FIXTURE_WORK === "1";
export const FX_JOB_ID = "fx-job-1";
export const FX_PLAN_ID = "fxplan-0001";
export const FX_SERVED_MODEL = "fixture-model";
/** Exported 2026-12-24 for `teams.ts`: the plan run's events end it. */
export const plan = { status: "running" };

/** The rich run's status as the next detail read will tell it (no read is spent). */
function richRunStatus(): string {
  return stepsDone() >= STEPS.length ? "completed" : "running";
}

function executionsList(): Json {
  const row = { execution_id: RICH_EXECUTION_ID, workflow_name: RICH_WORKFLOW, status: richRunStatus(), started_at: STARTED_AT };
  // R4_PTY_FIXTURE_RUNS=1 (lane runs, 2026-12-24): the runs of runs.ts too.
  const executions = [row, ...runsListRows()];
  return { executions, count: executions.length, total: executions.length, next_cursor: null };
}

const FX_JOB = {
  job_id: FX_JOB_ID,
  project_id: "fx",
  user_id: "fixture",
  job_type: "step",
  spec: {},
  status: "running",
  venue: "fx-hpc",
  created_at: "2026-12-04T00:00:00Z",
  updated_at: "2026-12-04T00:00:05Z",
};

const FX_ATTEMPT = {
  attempt_id: "fx-att-1",
  job_id: FX_JOB_ID,
  attempt_no: 1,
  backend: "slurm",
  status: "running",
  started_at: "2026-12-04T00:00:02Z",
  ended_at: null,
  detail: "on fx-node-01",
};

function durableList(): Json {
  return { jobs: [FX_JOB], total: 1, limit: 50, offset: 0, next_cursor: null };
}

function getJob(params: Json): Json {
  const id = String(params.job_id ?? "");
  if (id !== FX_JOB_ID) throw new Error(`job not found: ${id}`);
  return { job: { ...FX_JOB, id: FX_JOB_ID, state: FX_JOB.status, attempts: [FX_ATTEMPT] } };
}

function jobTraces(params: Json): Json {
  if (String(params.job_id ?? "") !== FX_JOB_ID) return { traces: [], count: 0 };
  return { traces: [{ step_name: "fit", status: "running", duration_ms: 12_000 }], count: 1 };
}

function teamRuns(): Json {
  const row = { kind: "plan", run_id: FX_PLAN_ID, name: "fx-plan", status: plan.status, phase: "executing", error: null, updated_at: nowIso() };
  return { runs: [row], count: 1 };
}

function planCancel(params: Json): Json {
  if (String(params.run_id ?? "") !== FX_PLAN_ID) throw new Error("team.not_found");
  plan.status = "cancelled";
  return { run_id: FX_PLAN_ID, status: plan.status };
}

function planResult(): Json {
  return { run_id: FX_PLAN_ID, status: plan.status, plan: "fit, then review", outputs: [] };
}

const WORK_ONLY: Record<string, (params: Json) => unknown> = {
  "workflow.executions.list": executionsList,
  "jobs.durable.list": durableList,
  get_job: getJob,
  "traces.job": jobTraces,
  "team.runs": teamRuns,
  "team.plan_cancel": planCancel,
  "team.plan_result": planResult,
  "teamup.list": () => ({ sessions: [], count: 0 }),
  "loops.list": () => ({ loops: [], count: 0 }),
  list_up_models: () => ({ models: [{ name: FX_SERVED_MODEL, label: "fixture", running: true }], session_model: FX_SERVED_MODEL }),
  list_stoppable_endpoints: () => ({ endpoints: [] }),
  list_jobs: () => ({ jobs: [] }),
  get_resources: () => ({ resources: { gpu: [], cpu: { percent: 3, count: 8 }, memory: { used: 2, total: 16 }, slurm_jobs: [], hostname: "pty-fixture" } }),
};

/** The handlers this module adds to the bridge's method table. */
export const WORK_HANDLERS: Record<string, (params: Json) => unknown> = {
  ...(WORK ? WORK_ONLY : {}),
  ...(RICH ? TEAM_HANDLERS : {}),
  "workflow.list": workflowList,
  inspect_subagent: inspectSubagent,
};
