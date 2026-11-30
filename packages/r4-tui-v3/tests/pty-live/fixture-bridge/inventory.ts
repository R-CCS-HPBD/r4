/** Cold-start owner inventories. Fixture data only: the production runtime
 * performs every pagination, detail merge, parenting and retirement policy. */

import type { DurableJobListResult, DurableJobListRow, RpcResult } from "../../../src/bridge/rpc-types.gen";

type Json = Record<string, unknown>;

export const INVENTORY = process.env.R4_PTY_FIXTURE_INVENTORY === "1";
export const ALPHA = "fixture-alpha";
export const BETA = "fixture-beta";
const WORK_CURSOR = "fx-alpha-workflows-2";
const JOB_CURSOR = "fx-alpha-jobs-2";

const LIVE_SUBMITTED = 1_760_000_100;

const state = {
  project: ALPHA,
  alphaWalk: 0,
  betaWalk: 0,
  release: null as (() => void) | null,
};

export function inventoryProject(): string {
  return state.project;
}

function workflowPage(rows: Json[], next: string | null): Json {
  return { status: "ok", count: rows.length, executions: rows, next_cursor: next };
}

function jobPage(rows: DurableJobListRow[], offset: number, next: string | null): DurableJobListResult {
  return { total: rows.length, jobs: rows, limit: 50, offset, next_cursor: next };
}

function doneWorkflow(project: string, index: number): Json {
  const short = project === ALPHA ? "alpha" : "beta";
  return {
    execution_id: `fx-${short}-done-${String(index).padStart(3, "0")}`,
    workflow_name: `fx-${short}-completed-${String(index).padStart(3, "0")}`,
    workflow_version: "1.0.0",
    user_id: "fixture",
    status: "succeeded",
    progress: 1,
    submitted_at: 1_760_000_000 + index,
    started_at: 1_760_000_001 + index,
    finished_at: 1_760_000_010 + index,
    error: null,
    steps_done: 2,
    steps_total: 2,
    durable_job_id: null,
  };
}

function liveWorkflow(project: string): Json {
  const short = project === ALPHA ? "alpha" : "beta";
  return {
    ...doneWorkflow(project, 0),
    execution_id: `fx-${short}-residual-run`,
    workflow_name: `fx-${short}-residuals`,
    status: "running",
    progress: 0.5,
    submitted_at: LIVE_SUBMITTED,
    started_at: 1_760_000_101,
    finished_at: null,
    steps_done: 0,
    durable_job_id: `fx-${short}-job`,
  };
}

function completedJob(project: string, index: number): DurableJobListRow {
  const short = project === ALPHA ? "alpha" : "beta";
  return {
    job_id: `fx-${short}-standalone-${String(index).padStart(3, "0")}`,
    project_id: project,
    user_id: "fixture",
    job_type: "completed_fixture_step",
    spec: { fixture_index: index },
    status: "completed",
    priority: 50,
    desired_max_attempts: 1,
    restart_policy: "never",
    ttl_seconds: 3600,
    remaining_alive_seconds: 0,
    fan_out_child_job_ids: [],
    venue: "compose",
    next_run_at: null,
    active_attempt_id: null,
    commit_attempt_id: null,
    created_at: new Date(Date.UTC(2025, 9, 20) + index * 1000).toISOString(),
    updated_at: new Date(Date.UTC(2025, 9, 20) + index * 1000 + 1000).toISOString(),
    last_state_change_at: new Date(Date.UTC(2025, 9, 20) + index * 1000 + 1000).toISOString(),
    attempts: null,
    execution_id: null,
  };
}

function liveJob(project: string): DurableJobListRow {
  const short = project === ALPHA ? "alpha" : "beta";
  return {
    ...completedJob(project, 0),
    job_id: `fx-${short}-job`,
    job_type: short === "alpha" ? "alpha_durable_fit" : "beta_durable_fit",
    status: "running",
    active_attempt_id: `attempt-${short}-1`,
  };
}

function alphaWorkflows(params: Json): Json | Promise<Json> {
  if (params.cursor === undefined) return workflowPage([liveWorkflow(ALPHA), ...Array.from({ length: 49 }, (_, i) => doneWorkflow(ALPHA, i + 1))], WORK_CURSOR);
  if (params.cursor !== WORK_CURSOR) throw new Error(`unknown workflow cursor: ${String(params.cursor)}`);
  if (state.alphaWalk === 0) {
    state.alphaWalk = 1;
    return workflowPage(Array.from({ length: 50 }, (_, i) => doneWorkflow(ALPHA, i + 50)), null);
  }
  return new Promise((resolve) => {
    state.release = () => {
      state.alphaWalk = 2;
      state.release = null;
      resolve(workflowPage(Array.from({ length: 50 }, (_, i) => doneWorkflow(ALPHA, i + 50)), null));
    };
  });
}

function alphaJobs(params: Json): Json {
  if (params.cursor === undefined) return jobPage([liveJob(ALPHA), ...Array.from({ length: 49 }, (_, i) => completedJob(ALPHA, i + 1))], 0, JOB_CURSOR);
  if (params.cursor !== JOB_CURSOR) throw new Error(`unknown job cursor: ${String(params.cursor)}`);
  return jobPage(Array.from({ length: 50 }, (_, i) => completedJob(ALPHA, i + 50)), 50, null);
}

function betaWorkflows(): Json {
  return state.betaWalk === 0 ? workflowPage([liveWorkflow(BETA)], null) : workflowPage([], null);
}

function betaJobs(): Json {
  if (state.betaWalk > 0) return jobPage([], 0, null);
  state.betaWalk = 1;
  return jobPage([liveJob(BETA)], 0, null);
}

function workList(params: Json): Json | Promise<Json> {
  const project = inventoryProject();
  if (project === ALPHA) return alphaWorkflows(params);
  if (project === BETA) return betaWorkflows();
  return workflowPage([], null);
}

function jobList(params: Json): Json {
  const project = inventoryProject();
  if (project === ALPHA) return alphaJobs(params);
  if (project === BETA) return betaJobs();
  return jobPage([], 0, null);
}

function detailFor(id: string): RpcResult<"workflow.detail"> {
  const short = id.startsWith("fx-alpha-") ? "alpha" : "beta";
  const execution = {
    execution_id: `fx-${short}-residual-run`,
    workflow_name: `fx-${short}-residuals`,
    status: "running",
    submitted_at: LIVE_SUBMITTED,
    started_at: 1_760_000_101,
    finished_at: null,
    error: null,
    progress: 0.5,
    params: {},
    steps: [
      { name: `${short}-fit`, status: "running", started_at: 1_760_000_101, finished_at: null, error: null, progress: 0.5, extra: {} },
      { name: `${short}-report`, status: "pending", started_at: null, finished_at: null, error: null, progress: 0, extra: {} },
    ],
    artifacts: [],
    durable_job_id: `fx-${short}-job`,
    cancel_requested: false,
    workflow_version: "1.0.0",
    source_sha256: `${short}-source-sha256`,
    gates: {},
  };
  return { execution };
}

export function inventoryWorkflowDetail(params: Json): RpcResult<"workflow.detail"> | null {
  const id = String(params.execution_id ?? "");
  return id === "fx-alpha-residual-run" || id === "fx-beta-residual-run" ? detailFor(id) : null;
}

function jobDetail(params: Json): RpcResult<"get_job"> {
  const id = String(params.job_id ?? "");
  const short = id === "fx-alpha-job" ? "alpha" : id === "fx-beta-job" ? "beta" : "";
  if (!short) throw new Error(`job not found: ${id}`);
  return {
    job: {
      id,
      job_id: id,
      state: "running",
      status: "running",
      job_type: `${short}_durable_fit`,
      project_id: inventoryProject(),
      attempts: [
        {
          attempt_id: `attempt-${short}-1`,
          attempt_no: 1,
          status: "running",
          backend: "compose",
          started_at: "2025-10-20T00:00:02Z",
          ended_at: null,
          detail: `${short} detail attempt`,
        },
      ],
    },
  };
}

export function selectInventoryProject(project: string): void {
  state.project = project;
}

/** A distinct later read sets the held alpha continuation free only after B's snapshot. */
export function releaseInventoryAlpha(): void {
  state.release?.();
}

/** Raw owner reads added only by the inventory scenario. */
export function inventoryHandlers(): Record<string, (params: Json) => unknown> {
  if (!INVENTORY) return {};
  return {
    "teamup.list": () => ({ sessions: [], count: 0 }),
    "loops.list": () => ({ loops: [], count: 0 }),
    "workflow.executions.list": workList,
    "jobs.durable.list": jobList,
    get_job: jobDetail,
  };
}
