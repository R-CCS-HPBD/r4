/**
 * The reads of the next-shell parity wave's pages (2026-12-24, lane pages;
 * audit rows IC-01 to IC-18, IC-28, IC-29): models with a probe problem,
 * endpoints with their facts, the machine with a load, the status page's
 * own reads, the sandbox, a project's status, a log with agents.
 *
 * Opt-in with `R4_PTY_FIXTURE_PAGES_MORE=1` (beside `R4_PTY_FIXTURE_PAGES=1`,
 * whose handlers it replaces), so every golden and journey recorded before
 * it keeps the bridge it was recorded against. The shapes are those of
 * `r4.companion.ui.bridge_server` (src/bridge/rpc-types.gen.ts). Every
 * name is an `fx-` name; no address of a real host, no credential.
 *
 * `fx-ep-2` is `provisioning` for its first `READY_AFTER` reads and `ready`
 * from then on, so a tour sees the "endpoint ready" notice of the poll.
 */

import { nowIso, SESSION_ID } from "./wire-out";

type Json = Record<string, unknown>;

export const PAGES_MORE = process.env.R4_PTY_FIXTURE_PAGES_MORE === "1";

const READY_AFTER = 3;
let endpointReads = 0;
let sandboxMode = "on";
const removed = new Set<string>();

function later(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

function models(): Json {
  return {
    models: [
      { name: "fx-chat-large", source: "fx-gateway", status: "ready", label: "FX chat large", is_profile_default: true },
      { name: "fx-chat-small", source: "fx-gateway", status: "ready", label: "fx-chat-small", is_profile_default: false },
      { name: "fx-vision", source: "fx-lab", status: "provisioning", label: "fx-vision", is_profile_default: false },
    ],
    current: "fx-chat-small",
    problems: [{ source: "fx-campus", error: "401 unauthorized: the key was refused" }],
  };
}

function upModels(): Json {
  return {
    models: [
      { name: "fx-chat-large", source: "registry", status: "running", label: "FX chat large", running: true },
      { name: "fx-embed", source: "registry", status: "stopped", label: "fx embedding model", running: false },
    ],
    session_model: "fx-chat-small",
  };
}

function secondStatus(): string {
  return endpointReads > READY_AFTER ? "ready" : "provisioning";
}

function endpoints(): Json {
  endpointReads += 1;
  const rows = [
    { id: "fx-ep-1", label: "fx-ep-1  ready  model=fx-chat-large backend=vllm fx-node-01:8000", status: "ready" },
    { id: "fx-ep-2", label: `fx-ep-2  ${secondStatus()}  model=fx-vision backend=vllm fx-node-02:8001`, status: secondStatus() },
  ];
  return { endpoints: rows.filter((row) => !removed.has(row.id)) };
}

function activeEndpoints(): Json[] {
  return [
    {
      instance_id: "fx-ep-1",
      model: "fx-chat-large",
      status: "ready",
      tier: "shared",
      owner_type: "project",
      url: "http://fx-node-01:8000/v1",
      host: "fx-node-01",
      port: 8000,
      backend: "vllm",
      created_at: later(-95),
      ready_at: later(-92),
      expires_at: later(47),
    },
  ];
}

const RUNTIME = {
  state: "ready",
  reason: "",
  phase: "running",
  lease_expires_at: "",
  source_names: ["fx-gateway", "fx-lab"],
  default_source: "fx-gateway",
  web_policy: "allowlist",
};

const USAGE = {
  summary: { total_tokens: 182_400, llm_calls: 23 },
  budget: { nearest_expiry_seconds: 47 * 60, active_endpoint_count: 2, warning_threshold_seconds: 3600 },
};

/** The server's snapshot with what the pages read beside it. */
function state(snapshot: () => unknown): Json {
  const base = snapshot() as Json;
  const session = { ...(base.session as Json), venue_runtime: { ...RUNTIME, lease_expires_at: later(42) }, sandbox: sandbox().sandbox, web_access: { mode: "allowlist", domains: ["arxiv.org"] } };
  const config = { ...(base.config as Json), username: "fx-user", credential: "jwt", profile: "fx-profile", source_name: "fx-gateway", project_id: "fx-alpha" };
  const skills = [{ name: "code", active: true }, { name: "plots", active: false }];
  return { ...base, session, config, skills, usage: USAGE, active_endpoints: activeEndpoints() };
}

function resources(): Json {
  return {
    resources: {
      gpu: [
        { index: 0, utilization: 87, memory_used: 71_000, memory_total: 81_920, temperature: 74 },
        { index: 1, utilization: 12, memory_used: 2_048, memory_total: 81_920, temperature: 41 },
      ],
      cpu: { percent: 31, count: 64 },
      memory: { total: 503.2, used: 483.1, percent: 96 },
      slurm_jobs: [{ job_id: "468124", status: "R", name: "fx-fit-array", time: "1:02:03", partition: "fx-gpu", nodes: "2" }],
      hostname: "fx-front",
    },
  };
}

function sandbox(): Json {
  return {
    sandbox: {
      mode: sandboxMode,
      source: "session",
      backend: "bwrap",
      available: true,
      reason: "",
      write_roots: ["/fx/work"],
      network: "blocked",
      tmp_dir: "/tmp/fx-sandbox",
      notice: "",
      detail: ["tools write only under the session's roots", "no network from a tool"],
    },
  };
}

function setSandbox(params: Json): Json {
  sandboxMode = String(params.mode ?? sandboxMode);
  return sandbox();
}

function eventLog(): Json {
  const at = nowIso().replace(/T.*/u, "T12:00:03Z");
  const row = (id: number, type: string, message: string, more: Json = {}): Json => ({ id, timestamp: at, event_type: type, message, tool_name: "", tool_status: "", tool_duration_ms: null, ...more });
  return {
    events: [
      row(1, "session_start", "session started"),
      row(2, "tool_call", "", { tool_name: "file_read", tool_status: "ok", tool_duration_ms: 1200, agent_id: "fx-agent-a" }),
      row(3, "tool_error", "no such file", { tool_name: "file_read", tool_status: "error", tool_duration_ms: 300, agent_id: "fx-agent-b", task_id: "fx-task-7" }),
      row(4, "task_progress", "fitting the residuals of the long baseline with the second model", { agent_id: "fx-agent-a", task_id: "fx-task-7", progress_pct: 40 }),
    ],
    session_id: SESSION_ID,
  };
}

function projects(): Json {
  return {
    projects: [
      { project_id: "fx-alpha", name: "FX Alpha", model: "fx-chat-large", active: true, gateway_url: "https://fx-gateway.invalid/v1" },
      { project_id: "fx-beta", name: "FX Beta", model: "", active: false, gateway_url: "https://fx-campus.invalid" },
    ],
    current: "fx-alpha",
  };
}

function projectStatus(params: Json): Json {
  return {
    status: {
      project_id: String(params.project_id ?? ""),
      registered: true,
      sessions: 4,
      knowledge: { documents: 12, last_indexed: "2026-12-20" },
      members: ["fx-user", "fx-guest"],
    },
  };
}

function stopEndpoint(command: string): Json | null {
  const match = /^\/endpoint down (\S+)/u.exec(command);
  if (match === null) return null;
  removed.add(match[1] ?? "");
  return { handled: true, output: [{ kind: "info", text: `stopped ${match[1]}` }] };
}

/** The handlers this module adds when `PAGES_MORE` is on; `slash` answers
 * `dispatch_slash_command` for the lines it knows, else `fallback` does. */
export function pageMoreHandlers(snapshot: () => unknown, fallback: (params: Json) => unknown): Record<string, (params: Json) => unknown> {
  if (!PAGES_MORE) return {};
  return {
    get_state: () => state(snapshot),
    get_status: () => ({ readiness: { ready: true, status: "ready", mode: "fixture", components: { umrs: { status: "ok" }, hpc: "ok" } }, state: state(snapshot) }),
    list_models: models,
    list_up_models: upModels,
    list_stoppable_endpoints: endpoints,
    get_resources: resources,
    "quota.units": () => ({ cpu_process: { current: 3, limit: 8 }, disk_bytes: { current: 9_700_000_000, limit: 10_000_000_000 } }),
    "search_server.status": () => ({ state: "down", url: "", engine: "searxng", starting: false, external_url: "" }),
    "source.list_remote": () => ({
      rows: [
        { name: "fx-gateway", kind: "gateway", url: "", provider: "", has_api_key: true, remote: true, pushed: true, eligible: true },
        { name: "fx-lab", kind: "openai", url: "", provider: "fx", has_api_key: true, remote: false, pushed: false, eligible: true },
        { name: "fx-campus", kind: "openai", url: "", provider: "fx", has_api_key: false, remote: false, pushed: false, eligible: false },
      ],
      remote_available: true,
    }),
    "circles.list": () => ({ circles: [{ name: "fx-circle", circle_id: "fx-c1" }], count: 1 }),
    "jobs.durable.list": () => ({ jobs: [{ job_id: "fx-job-1", job_type: "fx-train-job", venue: "fx-site", status: "running" }] }),
    "session.sandbox_get": sandbox,
    "session.sandbox_set": setSandbox,
    get_event_log: eventLog,
    project_list: projects,
    project_status: projectStatus,
    project_register: (params: Json) => ({ ok: true, project_id: String(params.project_id ?? ""), message: `registered ${String(params.project_id ?? "")}` }),
    project_delete: (params: Json) => ({ ok: true, project_id: String(params.project_id ?? ""), message: `deleted ${String(params.project_id ?? "")}` }),
    dispatch_slash_command: (params: Json) => stopEndpoint(String(params.command ?? "")) ?? fallback(params),
  };
}
