/**
 * The shell2 pages' reads (lane UX-S6a: Library, Compute, run workflow,
 * Settings, Projects, `/status`, `/log`), answered from canned rows.
 *
 * Opt-in with `R4_PTY_FIXTURE_PAGES=1`, so the journeys written before this
 * lane keep the bridge they were recorded against (several of these
 * methods answered `unknown method` there). The shapes are those of
 * `r4.companion.ui.bridge_server` (src/bridge/rpc-types.gen.ts). No
 * address, no credential: the snapshot is the server's own `snapshot()`.
 */

import { inventoryHandlers } from "./inventory";
import { nowIso, SESSION_ID } from "./wire-out";

type Json = Record<string, unknown>;

export const PAGES = process.env.R4_PTY_FIXTURE_PAGES === "1";

/** The workflow the Library and the run form show. */
export const PAGES_WORKFLOW = "fit-residuals";

function workflowList(): Json {
  const row = (name: string, description: string, version: string): Json => ({
    workflow_name: name,
    name,
    description,
    scope: "project",
    shared: false,
    version,
  });
  return {
    workflows: [row(PAGES_WORKFLOW, "fit a line to the picks", "1.2.0"), row("video-track", "detect and track objects", "")],
    count: 2,
  };
}

/** The registered package of `PAGES_WORKFLOW` (2026-12-25): one whole file,
 * one the server cut, and a cut file list. */
function workflowPackage(params: Json): Json {
  if (String(params.workflow_name ?? "") !== PAGES_WORKFLOW) throw new Error("workflow.not_found");
  return {
    workflow_name: PAGES_WORKFLOW,
    version: "1.2.0",
    versions: ["1.2.0"],
    user_id: "fixture",
    scope: "project",
    steps: [{ name: "fit" }],
    files: [
      { path: "steps/fit.py", bytes: 38, lines: 2, content: "import numpy\nprint('fixture fit done')\n", truncated: false },
      { path: "steps/big.py", bytes: 81_920, lines: 2, content: "a = 1\nb = 2", truncated: true },
    ],
    files_truncated: true,
  };
}

/** workflow.export: names a path, writes nothing. */
function workflowExport(params: Json): Json {
  return { ok: true, workflow_name: String(params.workflow_name ?? ""), path: "/fixture/fit-residuals_1.2.0.zip", files: 3, excluded: 1 };
}

function workflowDescribe(params: Json): Json {
  return {
    status: "ok",
    workflow_name: String(params.workflow_name ?? PAGES_WORKFLOW),
    version: "1.2.0",
    description: "fit a line to the picks",
    parameter_schema: {
      type: "object",
      properties: {
        picks: { type: "string", description: "the picks file" },
        order: { type: "integer", default: 1, description: "polynomial order" },
      },
      required: ["picks"],
    },
  };
}

/** workflow.run: accepted, never executed. */
function workflowRun(params: Json): Json {
  return {
    execution_id: "wf-fixture-01",
    workflow_name: String(params.workflow_name ?? ""),
    status: "submitted",
    artifacts: null,
    outputs: null,
    error: null,
  };
}

function eventLog(): Json {
  const at = nowIso().replace(/T.*/u, "T12:00:03Z");
  return {
    events: [
      { id: 1, timestamp: at, event_type: "session_start", message: "session started", tool_name: "", tool_status: "", tool_duration_ms: null },
      { id: 2, timestamp: at, event_type: "tool_call", message: "", tool_name: "file_read", tool_status: "ok", tool_duration_ms: 1200 },
      { id: 3, timestamp: at, event_type: "tool_error", message: "no such file", tool_name: "file_read", tool_status: "error", tool_duration_ms: 300 },
    ],
    session_id: SESSION_ID,
  };
}

/** The display-only identity of the snapshot's `config` (plan 2026-12-04,
 * gap CN5): what `/status` shows. No address, no credential value. */
const IDENTITY = { username: "probe-user", credential: "jwt", profile: "default", source_name: "rccs" };

/** get_status: the readiness with UMRS and HPC checks, and the snapshot
 * with the identity in its `config`. */
function status(snapshot: () => unknown): Json {
  const state = snapshot() as Json;
  const config = { ...((state.config as Json | undefined) ?? {}), ...IDENTITY };
  return {
    readiness: { ready: true, status: "ready", mode: "fixture", components: { umrs: { status: "ok" }, hpc: "ok" } },
    state: { ...state, config },
  };
}

/** get_job (`/job <id>`, gap J3): one attempt for the fixture's job. The
 * inventory scenario's jobs keep their own answers. */
function jobDetail(params: Json): Json {
  const id = String(params.job_id ?? "");
  const inventory = inventoryHandlers().get_job;
  if (id !== "fx-job-1" && inventory) return inventory(params) as Json;
  if (id !== "fx-job-1") throw new Error(`job not found: ${id}`);
  const attempt = { attempt_id: "fx-attempt-1", attempt_no: 1, status: "running", backend: "slurm", started_at: "2025-10-20T00:00:02Z", ended_at: null, detail: "fixture attempt" };
  return { job: { id, job_id: id, state: "running", status: "running", job_type: "fx-train-job", attempts: [attempt] } };
}

/** session.side_question (`/btw`, gap S10): a canned answer, never a turn. */
function sideQuestion(params: Json): Json {
  return { question: String(params.question ?? ""), answer: "FIXTURE-BTW-ANSWER: 4" };
}

export interface PageScenarioHooks {
  currentProject?: () => string;
  switchProject?: (project: string) => void;
  afterGetState?: () => void;
}

/** The handlers this module adds when `PAGES` is on. */
export function pageHandlers(snapshot: () => unknown, hooks: PageScenarioHooks = {}): Record<string, (params: Json) => unknown> {
  if (!PAGES) return {};
  return {
    get_state: () => {
      const result = snapshot();
      if (hooks.afterGetState) setTimeout(hooks.afterGetState, 0);
      return result;
    },
    get_status: () => status(snapshot),
    get_job: jobDetail,
    "session.side_question": sideQuestion,
    get_event_log: eventLog,
    "workflow.list": workflowList,
    workflow_describe: workflowDescribe,
    "workflow.package": workflowPackage,
    "workflow.export": workflowExport,
    "workflow.run": workflowRun,
    list_mcp_servers: () => ({
      servers: [{ name: "docs-search", source: "local", enabled: true, status: "connected", description: "search the docs" }],
    }),
    list_skills: () => ({ skills: [{ name: "code", description: "run and edit code", active: true, source: "builtin", tools: ["a", "b"] }] }),
    list_jobs: () => ({ jobs: [{ id: "job-1", task_description: "train the picker", status: "running" }] }),
    list_stoppable_endpoints: () => ({ endpoints: [{ id: "fx-ep-1", label: "fx-endpoint-model", status: "ready" }] }),
    project_list: () => {
      const alpha = hooks.currentProject?.() ?? "";
      const projects = [
        { project_id: "alpha", name: "Alpha", model: "" },
        { project_id: "beta", name: "Beta", model: "" },
      ];
      return {
        projects: alpha ? projects.map((row) => ({ ...row, project_id: `fixture-${row.project_id}` })) : projects,
        current: hooks.currentProject?.() ?? "",
      };
    },
    project_switch: (params: Json) => {
      const project_id = String(params.project_id ?? "");
      hooks.switchProject?.(project_id);
      return {
        ok: true,
        project_id,
        selected: true,
        config_changed: hooks.switchProject !== undefined,
        note: "fixture: selection only",
      };
    },
  };
}
