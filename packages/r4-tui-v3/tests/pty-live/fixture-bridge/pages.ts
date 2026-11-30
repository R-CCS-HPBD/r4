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
    get_status: () => ({ readiness: { status: "ready", mode: "fixture" }, state: snapshot() }),
    get_event_log: eventLog,
    "workflow.list": workflowList,
    workflow_describe: workflowDescribe,
    "workflow.run": workflowRun,
    list_mcp_servers: () => ({
      servers: [{ name: "docs-search", source: "local", enabled: true, status: "connected", description: "search the docs" }],
    }),
    list_skills: () => ({ skills: [{ name: "code", description: "run and edit code", active: true, source: "builtin", tools: ["a", "b"] }] }),
    list_jobs: () => ({ jobs: [{ id: "job-1", task_description: "train the picker", status: "running" }] }),
    list_stoppable_endpoints: () => ({ endpoints: [] }),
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
