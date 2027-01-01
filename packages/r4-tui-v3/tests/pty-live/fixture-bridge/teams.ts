/**
 * R4_PTY_FIXTURE_TEAMS=1: a team-up, a research loop, a plan run with its
 * events and a plan of record, for the next shell's Tasks list and its
 * team, loop and plan-run viewers (2026-12-24, next-shell parity wave, lane
 * teams). Additive: without the switch nothing here is mounted, so every
 * journey and golden that existed sees the bridge it always saw.
 *
 * Shapes are the bridge contract's (src/bridge/rpc-types.gen.ts); the plan
 * lines are `team_plan_bridge.py`'s (`run_id`, no `session_id`).
 *
 * - the team: `fxteam-0001` is listed; `teamup.run` plays one iteration
 *   (work.ts); pause, resume, cancel, logs, report, tailor and
 *   `teamup.spawn_agent_session` answer.
 * - the loop: `fxloop-0001`, running, two tracks, two iterations.
 * - the plan run: `fxplan-0001` plays its events once, from the first
 *   `team.runs` read: three agents, one fails; then it ends `partial`.
 * - the plan of record: three steps, one done, one with a sub-step.
 */

import type { RpcResult } from "../../../src/bridge/rpc-types.gen";
import { emit, nowIso, sleep } from "./wire-out";
import { FX_PLAN_ID, FX_TEAM_ID, TEAM_HANDLERS, plan, team } from "./work";

type Json = Record<string, unknown>;

export const TEAMS = process.env.R4_PTY_FIXTURE_TEAMS === "1";
export const FX_LOOP_ID = "fxloop-0001";
/** The session `teamup.spawn_agent_session` names: the first listed one
 * (`R4_PTY_FIXTURE_SESSIONS=1` makes it loadable). */
export const FX_ROLE_SESSION = "fxsess00-0000-0000-0000-000000000000";

// ── the team-up's other verbs ───────────────────────────────────────────────

function requireTeam(params: Json): void {
  const id = String(params.session_id ?? "");
  if (id !== FX_TEAM_ID) throw new Error(`Session not found: ${id}`);
}

function lifecycle(status: string): (params: Json) => RpcResult<"teamup.pause"> {
  return (params) => {
    requireTeam(params);
    team.status = status;
    return { session_id: FX_TEAM_ID, status };
  };
}

function teamupLogs(params: Json): RpcResult<"teamup.logs"> {
  requireTeam(params);
  const entries = Array.from({ length: team.iteration }, (_, n) => [
    `[iteration ${n + 1}] pm: Plan: fit per station, then review the residuals.`,
    `[iteration ${n + 1}] pg: wrote src/fit.py (48 lines)`,
    `[iteration ${n + 1}] cd: lint timed out after 60s`,
  ]).flat();
  return { session_id: FX_TEAM_ID, entries, count: entries.length };
}

function teamupReport(params: Json): RpcResult<"teamup.report"> {
  requireTeam(params);
  return { session_id: FX_TEAM_ID, report: `# fx-residual-team\n\nIterations run: ${team.iteration}.\nThe per-station fit is in src/fit.py; the lint step timed out.` };
}

function teamupTailor(params: Json): RpcResult<"teamup.tailor"> {
  requireTeam(params);
  return { session_id: FX_TEAM_ID, root: "pm", tailored: ["pm", "se"], kept_default: ["pg", "cd"], answers_chars: 900 };
}

function spawnAgentSession(params: Json): RpcResult<"teamup.spawn_agent_session"> {
  requireTeam(params);
  const role = String(params.role ?? "");
  return { session_id: FX_ROLE_SESSION, title: `${role} of fx-residual-team`, role };
}

// ── the loop ────────────────────────────────────────────────────────────────

const loop = { status: "running" };

function loopRow(): Json {
  return {
    loop_id: FX_LOOP_ID,
    status: loop.status,
    phase: "experiment",
    current_iteration: 2,
    max_iterations: 5,
    research_goal: "find why the residuals of the northern stations drift with depth",
    project_id: "fx",
  };
}

function requireLoop(params: Json): void {
  const id = String(params.loop_id ?? "");
  if (id !== FX_LOOP_ID) throw new Error(`loop not found: ${id}`);
}

function loopsStatus(params: Json): RpcResult<"loops.status"> {
  requireLoop(params);
  return {
    ...(loopRow() as { loop_id: string; project_id: string; research_goal: string; status: string; phase: string; current_iteration: number; max_iterations: number }),
    total_hypotheses_tested: 3,
    total_experiments_run: 4,
    total_findings: 1,
    success_rate: 0.5,
    started_at: "2026-12-24T00:00:00Z",
    completed_at: "",
    metadata: {},
  };
}

function researchLoopStatus(params: Json): Json {
  requireLoop(params);
  return {
    type: "research_loop_status",
    ...loopRow(),
    tracks: [
      { track_id: "h1", status: "active", hypothesis: "the velocity model is too slow below 20 km", turns: 3 },
      { track_id: "h2", status: "closed", hypothesis: "the picks of two stations carry a clock offset", turns: 2 },
    ],
    max_tracks: 2,
    runtime: "local",
    durable: false,
    distributed: false,
    backends: [],
    recent_iterations: [
      { iteration_id: "fxit-2", loop_id: FX_LOOP_ID, iteration_number: 2, phase: "experiment", status: "running", hypothesis: "the velocity model is too slow below 20 km", summary: {} },
      {
        iteration_id: "fxit-1",
        loop_id: FX_LOOP_ID,
        iteration_number: 1,
        phase: "evaluate",
        status: "completed",
        hypothesis: "the picks of two stations carry a clock offset",
        summary: { evaluation: "rejected: the offset is under 0.02 s at both stations", next_step: "test the velocity model below 20 km" },
      },
    ],
  };
}

function loopControl(status: string): (params: Json) => Json {
  return (params) => {
    requireLoop(params);
    loop.status = status;
    return { loop_id: FX_LOOP_ID, status, message: "" };
  };
}

// ── the plan run: its row, its events, its result ───────────────────────────

const run = { started: 0, ok: 0, failed: 0, tokens: 0, playing: false };

function planEvent(kind: string, fields: Json = {}): void {
  emit({ team_event: { run_id: FX_PLAN_ID, plan: "fx-plan", kind, ...fields, emitted_at: nowIso() } });
}

async function agentPlays(agent: string, tool: string, tokens: number, result: string | null): Promise<void> {
  run.started += 1;
  planEvent("agent_started", { agent, model: "fixture-model", step: agent.split("#")[0] });
  await sleep(400);
  planEvent("agent_round", { agent, round: 1, input_tokens: Math.round(tokens * 0.7), output_tokens: Math.round(tokens * 0.3) });
  planEvent("agent_tool", { agent, tool, state: "running" });
  await sleep(600);
  run.tokens += tokens;
  if (result === null) {
    run.failed += 1;
    return planEvent("agent_failed", { agent, reason: "no answer in 3 rounds", refused_tools: ["shell_exec"], tokens });
  }
  run.ok += 1;
  planEvent("agent_result", { agent, tokens, preview: result });
}

/** The run's events, once: `team_plan_bridge.py`'s order for a small plan. */
async function playPlan(): Promise<void> {
  await sleep(300);
  planEvent("plan_started");
  planEvent("phase", { phase: "executing" });
  await agentPlays("fit#1", "python_exec", 4_200, "The per-station fit converged for 36 of 39 stations; the three outliers are all north of 60N.");
  await agentPlays("fit#2", "python_exec", 3_900, "The depth term is significant below 20 km (p < 0.01).");
  await agentPlays("review#1", "file_read", 1_100, null);
  planEvent("budget_warning", { spent_tokens: run.tokens, token_ceiling: 11_500 });
  await sleep(4_000);
  plan.status = "partial";
  planEvent("plan_finished", { status: "partial", spent_tokens: run.tokens });
}

function teamRuns(): Json {
  if (!run.playing) {
    run.playing = true;
    void playPlan();
  }
  const row = {
    kind: "plan",
    run_id: FX_PLAN_ID,
    name: "fx-plan",
    status: plan.status,
    engine: "plan",
    attempt: "1",
    phase: "executing",
    agents: { started: run.started, ok: run.ok, null: run.failed, roles: ["fit", "review"] },
    cost: { tokens: run.tokens, llm_calls: run.started },
    error: null,
    updated_at: nowIso(),
    live: plan.status === "running",
  };
  return { runs: [row], count: 1 };
}

function planResult(params: Json): Json {
  if (String(params.run_id ?? "") !== FX_PLAN_ID) throw new Error("team.not_found");
  const over = plan.status !== "running";
  return {
    ok: true,
    run_id: FX_PLAN_ID,
    plan: "fx-plan",
    status: plan.status,
    progress: { stage: "execute", attempt: "1", phase: "executing", agents_ok: run.ok, agents_null: run.failed, tokens: run.tokens, budget_warning: run.failed > 0, elapsed_sec: 42 },
    steps: { fit: { status: run.ok >= 2 ? "ok" : "running" }, review: { status: run.failed > 0 ? "failed" : "pending" } },
    ...(over ? { result_path: "/fx-workspace/.r4/plans/fxplan-0001/result.json", output: { fit: {}, depth_term: {} }, note: "the review step gave no answer; the fit results stand", next: "run the review again with a larger budget" } : {}),
  };
}

// ── the plan of record (get_session_plan) ───────────────────────────────────

function planStep(id: string, title: string, status: string, progress: number, parent: string | null = null, children: string[] = []): Json {
  const at = "2026-12-24T00:00:00Z";
  return { id, parent_id: parent, title, status, progress, created_at: at, updated_at: at, completed_at: status === "completed" ? at : null, notes: "", depends_on: [], child_ids: children };
}

function sessionPlan(): Json {
  return {
    steps: [
      planStep("p1", "read the picks and drop the bad stations", "completed", 100),
      planStep("p2", "fit the residuals per station", "in_progress", 50, null, ["p2a"]),
      planStep("p2a", "fit the northern stations with the depth term", "in_progress", 0, "p2"),
      planStep("p3", "write the summary", "pending", 0),
    ],
  };
}

/** The handlers of the switch; empty without it. Mounted after work.ts's,
 * so they replace its empty team and loop lists and its plan run. */
export const TEAMS_HANDLERS: Record<string, (params: Json) => unknown> = TEAMS
  ? {
      ...TEAM_HANDLERS,
      "teamup.pause": lifecycle("paused"),
      "teamup.resume": lifecycle("running"),
      "teamup.cancel": lifecycle("cancelled"),
      "teamup.logs": teamupLogs,
      "teamup.report": teamupReport,
      "teamup.tailor": teamupTailor,
      "teamup.spawn_agent_session": spawnAgentSession,
      "loops.list": () => ({ loops: [loopRow()], count: 1 }),
      "loops.status": loopsStatus,
      "research_loop.status": researchLoopStatus,
      "loops.pause": loopControl("paused"),
      "loops.resume": loopControl("running"),
      "loops.stop": loopControl("stopped"),
      "team.runs": teamRuns,
      "team.plan_result": planResult,
      get_session_plan: sessionPlan,
    }
  : {};
