/**
 * The team-up, loop and plan-run viewers (2026-12-24, next-shell parity
 * wave, lane teams; audit TEAM-1, TEAM-5..9, LOOP-1, PRUN-1, PRUN-3):
 * `targets-team.ts`, `render-team.ts`, `render-loop.ts`,
 * `render-plan-run.ts`, `verbs-team.ts`. Before this wave none of them
 * existed: Enter on these Tasks opened a Thread with no turns.
 */

import { describe, expect, test } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import type { Task } from "../../../r4-console-core/src/view/index";
import { loopLines, NO_ITERATIONS } from "../../src/shell2/viewers/render-loop";
import { NO_AGENT_EVENTS, planRunLines } from "../../src/shell2/viewers/render-plan-run";
import { NO_ROLES, teamLines } from "../../src/shell2/viewers/render-team";
import {
  LOOP_HIDDEN,
  TEAM_LOG_LIMIT,
  detailTarget,
  logsTarget,
  loopView,
  planRunView,
  readTeamTarget,
  ringMark,
  teamBehind,
  teamFollowed,
  teamLogsText,
  teamView,
} from "../../src/shell2/viewers/targets-team";
import { loadPlan, taskTarget } from "../../src/shell2/viewers/targets";
import type { ViewerContent, ViewerState, ViewerTarget } from "../../src/shell2/viewers/types";
import { viewerVerbs } from "../../src/shell2/viewers/verbs";
import { cancelSaid, runSaid, statusSaid, tailorSaid, talkSaid } from "../../src/shell2/viewers/verbs-team";

type Json = Record<string, unknown>;

const TEAM: Extract<ViewerTarget, { kind: "team" }> = { kind: "team", sid: "s1", taskId: "teamup:fxteam-1", title: "fx-team", teamId: "fxteam-1" };
const LOOP: Extract<ViewerTarget, { kind: "loop" }> = { kind: "loop", sid: "s1", taskId: "loop:fxloop-1", title: "fx-loop", loopId: "fxloop-1" };
const RUN: Extract<ViewerTarget, { kind: "planrun" }> = { kind: "planrun", sid: "s1", taskId: "teamrun:fxplan-1", title: "fx-plan", runId: "fxplan-1" };

function role(name: string, fields: Json = {}): Json {
  return { role: name, status: "idle", current_task: `task of ${name}`, errors: [], messages_sent: 1, messages_received: 2, prompt: `You are ${name}.`, prompt_source: "default", model: "fixture-model", ...fields };
}

const STATUS = {
  session_id: "fxteam-1",
  name: "fx-team",
  crew_pack: "hpc",
  status: "running",
  iteration: 1,
  max_iterations: 3,
  agents: { pm: role("pm"), cd: role("cd", { status: "error", errors: ["an old error", "lint timed out after 60s"], prompt_source: "override" }) },
  current_sota: null,
  started_at: "2026-12-24T00:00:00Z",
  updated_at: "2026-12-24T00:05:00Z",
};

function event(kind: string, fields: Json = {}): Json {
  return { session_id: "fxteam-1", session_name: "fx-team", kind, iteration: 1, emitted_at: "2026-12-24T00:01:02Z", ...fields };
}

const RING = [
  event("iteration_started"),
  event("agent_activity", { role: "pm", activity_kind: "tool_call", name: "file_read", preview: '{"path": "data/picks.csv"}' }),
  event("agent_message", { role: "pm", preview: "Plan: fit per station, then review the residuals." }),
  event("agent_activity", { role: "cd", activity_kind: "tool_result", status: "error", preview: "lint timed out after 60s" }),
  event("run_finished", { status: "running", continued: true, errors: [{ role: "cd", error: "lint timed out after 60s" }] }),
];

const texts = (lines: ReturnType<typeof teamLines>): string[] => lines.map(rowText);
const of = (target: ViewerTarget, content?: ViewerContent): ViewerState => ({ target, load: content ? { phase: "ready", content } : { phase: "loading" }, scroll: 0, follow: false });

describe("teamView and teamLines: the whole team", () => {
  const team = teamView(TEAM, STATUS, RING)!;

  test("the head, how the last run ended, every role with its task, its error and what it did last", () => {
    expect(texts(teamLines(team, 100))).toEqual([
      "fx-team · running · iter 1/3 · crew hpc",
      "started 2026-12-24 00:00 · updated 2026-12-24 00:05",
      "last run: iteration 1 done, 1 role failed",
      "",
      "roles (2)",
      "  ◦ pm · idle · fixture-model · sent 1",
      "      task: task of pm",
      "      last: said: Plan: fit per station, then review the residuals.",
      "  ✗ cd · error · fixture-model · sent 1",
      "      task: task of cd",
      "      error: lint timed out after 60s",
      "      last: failed lint timed out after 60s",
      "",
      "recent",
      "  00:01:02 iteration 1 started",
      '  00:01:02 pm called file_read {"path": "data/picks.csv"}',
      "  00:01:02 pm said: Plan: fit per station, then review the residuals.",
      "  00:01:02 cd failed lint timed out after 60s",
      "  00:01:02 iteration 1 done, 1 role failed",
    ]);
  });

  test("at 40 columns nothing is cut: every word is on a row no wider than 40", () => {
    const rows = texts(teamLines(team, 40));
    expect(Math.max(...rows.map((row) => row.length))).toBeLessThanOrEqual(40);
    expect(rows.join(" ").replace(/\s+/gu, " ")).toContain("said: Plan: fit per station, then review the residuals.");
    expect(rows.join("\n")).not.toContain("…");
  });

  test("a status with no role says so; a reply that is no object is not a team", () => {
    expect(texts(teamLines(teamView(TEAM, { ...STATUS, agents: {} }, [])!, 80))).toContain(`  ${NO_ROLES}`);
    expect(teamView(TEAM, "nope", [])).toBeNull();
  });

  test("the view names the events it was built from; new events put it behind", () => {
    expect(team.mark).toBe(ringMark(RING as never));
    const content: ViewerContent = { kind: "team", team };
    expect(teamBehind(TEAM, content, { teamEvents: () => RING as never })).toBe(false);
    expect(teamBehind(TEAM, content, { teamEvents: () => [...RING, event("iteration_started", { iteration: 2 })] as never })).toBe(true);
    expect(teamBehind(LOOP, content, {})).toBe(false);
  });
});

describe("teamView and teamLines: one role", () => {
  test("its counts, its task, its whole last answer, what it did and its prompt with where that comes from", () => {
    const team = teamView({ ...TEAM, role: "pm" }, STATUS, RING)!;
    expect(texts(teamLines(team, 100))).toEqual([
      "pm of fx-team · idle · fixture-model",
      "sent 1 · received 2",
      "task: task of pm",
      "",
      "last answer",
      "  Plan: fit per station, then review the residuals.",
      "",
      "what it did (2)",
      '  00:01:02 called file_read {"path": "data/picks.csv"}',
      "  00:01:02 said: Plan: fit per station, then review the residuals.",
      "",
      "prompt (default)",
      "  You are pm.",
    ]);
  });

  test("a role with a tailored prompt says so, and its error is a row", () => {
    const rows = texts(teamLines(teamView({ ...TEAM, role: "cd" }, STATUS, RING)!, 100));
    expect(rows).toContain("prompt (tailored to this project)");
    expect(rows).toContain("error: lint timed out after 60s");
  });
});

describe("teamLogsText", () => {
  test("the entries as lines; an empty log says so; a reply without entries is not a log", () => {
    expect(teamLogsText({ entries: ["a", "b"] })).toBe("a\nb");
    expect(teamLogsText({ entries: [] })).toBe("no log entries yet");
    expect(teamLogsText({})).toBeNull();
  });
});

const LOOP_DETAIL = {
  loop_id: "fxloop-1",
  status: "running",
  phase: "experiment",
  current_iteration: 2,
  max_iterations: 5,
  research_goal: "find why the residuals drift with depth",
  tracks: [{ track_id: "h1", status: "active", hypothesis: "the model is too slow below 20 km", turns: 3 }],
  max_tracks: 2,
  runtime: "local",
  durable: false,
  recent_iterations: [{ iteration_number: 1, phase: "evaluate", status: "completed", hypothesis: "a clock offset", summary: { evaluation: "rejected" } }],
};
const LOOP_TOTALS = { loop_id: "fxloop-1", status: "running", total_hypotheses_tested: 3, total_experiments_run: 4, total_findings: 1, success_rate: 0.5, started_at: "2026-12-24T00:00:00Z", completed_at: "" };

describe("loopView and loopLines (audit LOOP-1)", () => {
  test("the head, the totals, where it runs, the goal, the tracks and the iterations", () => {
    const loop = loopView("fxloop-1", LOOP_DETAIL, LOOP_TOTALS);
    if ("error" in loop) throw new Error(loop.error);
    expect(texts(loopLines(loop, 100))).toEqual([
      "loop fxloop-1 · running · phase experiment",
      "iter 2/5 · hypotheses 3 · experiments 4 · findings 1 · success 50%",
      "started 2026-12-24 00:00 · runs local · ends with this console",
      "goal: find why the residuals drift with depth",
      "",
      "tracks (1 of 1 active, at most 2 at once)",
      "  ⠋ h1 · active · turns 3",
      "      hypothesis: the model is too slow below 20 km",
      "",
      "recent iterations (1)",
      "  ✓ #1 · evaluate · completed",
      "      hypothesis: a clock offset",
      "      evaluation: rejected",
    ]);
  });

  test("without the totals the loop is still shown; with no iteration it says so", () => {
    const loop = loopView("fxloop-1", { ...LOOP_DETAIL, recent_iterations: [], tracks: [] }, undefined);
    if ("error" in loop) throw new Error(loop.error);
    const rows = texts(loopLines(loop, 60));
    expect(rows[0]).toBe("loop fxloop-1 · running · phase experiment");
    expect(rows).toContain(`  ${NO_ITERATIONS}`);
    expect(Math.max(...rows.map((row) => row.length))).toBeLessThanOrEqual(60);
  });

  test("a loop the server hides is an error with the server's words", () => {
    expect(loopView("x", { found: false, message: "No research loop found: x" }, undefined)).toEqual({ error: "No research loop found: x" });
    expect(loopView("x", { found: false }, undefined)).toEqual({ error: LOOP_HIDDEN });
    expect(loopView("x", "nope", undefined)).toEqual({ error: "the loop is not readable" });
  });
});

function planLine(kind: string, fields: Json = {}): Json {
  return { run_id: "fxplan-1", plan: "fx-plan", kind, emitted_at: "2026-12-24T00:02:00Z", ...fields };
}

const PLAN_RING = [
  planLine("plan_started"),
  planLine("agent_started", { agent: "fit#1", model: "fixture-model" }),
  planLine("agent_result", { agent: "fit#1", tokens: 4200, preview: "The fit converged for 36 of 39 stations." }),
  planLine("agent_started", { agent: "review#1", model: "fixture-model" }),
  planLine("agent_failed", { agent: "review#1", tokens: 1100, reason: "no answer in 3 rounds", refused_tools: ["shell_exec"] }),
  planLine("plan_finished", { status: "partial" }),
];
const PLAN_REPLY = {
  ok: true,
  run_id: "fxplan-1",
  plan: "fx-plan",
  status: "partial",
  progress: { stage: "execute", attempt: "1", phase: "executing", agents_ok: 1, agents_null: 1, tokens: 5300, budget_warning: true, elapsed_sec: 42 },
  result_path: "/fx-workspace/result.json",
  output: { fit: {} },
  note: "the review gave no answer",
  next: "run the review again",
};

describe("planRunView and planRunLines (audit PRUN-1, PRUN-2)", () => {
  test("the head, the counts, what the run says, each agent with its answer, the result and the events", () => {
    const run = planRunView(RUN, PLAN_REPLY, PLAN_RING as never, { run_id: "fxplan-1", agents: { started: 2, ok: 1, null: 1 } } as never)!;
    expect(texts(planRunLines(run, 100))).toEqual([
      "plan fx-plan · partial",
      "stage execute · phase executing · attempt 1",
      "agents 1 ok of 2 · 1 failed · 5.3k tok · 42s",
      "80% of the token budget is spent",
      "note: the review gave no answer",
      "next: run the review again",
      "",
      "agents (2)",
      "  ✓ fit#1 · ok · fixture-model · 4.2k tok",
      "      said: The fit converged for 36 of 39 stations.",
      "  ✗ review#1 · failed · fixture-model · 1.1k tok",
      "      why: no answer in 3 rounds · refused shell_exec",
      "",
      "result",
      "  file: /fx-workspace/result.json",
      "  outputs: fit",
      "",
      "recent",
      "  00:02:00 started",
      "  00:02:00 finished: partial",
    ]);
  });

  test("the agent the viewer was opened for comes first, with its answer whole", () => {
    const run = planRunView({ ...RUN, agent: "review#1" }, PLAN_REPLY, PLAN_RING as never, undefined)!;
    const rows = texts(planRunLines(run, 100));
    expect(rows.indexOf("  ✗ review#1 · failed · fixture-model · 1.1k tok")).toBeLessThan(rows.indexOf("  ✓ fit#1 · ok · fixture-model · 4.2k tok"));
    expect(rows).toContain("      no answer in 3 rounds · refused shell_exec");
  });

  test("a run this console saw no event of says so, and keeps the reply's totals", () => {
    const rows = texts(planRunLines(planRunView(RUN, PLAN_REPLY, [], undefined)!, 44));
    expect(rows.join(" ").replace(/\s+/gu, " ")).toContain(NO_AGENT_EVENTS);
    expect(rows).toContain("agents 1 ok · 1 failed · 5.3k tok · 42s");
    expect(Math.max(...rows.map((row) => row.length))).toBeLessThanOrEqual(44);
    expect(planRunView(RUN, null, [], undefined)).toBeNull();
  });
});

function task(fields: Partial<Task> & Pick<Task, "id" | "kind">): Task {
  return { sessionId: "s1", title: "t", state: "running", steerable: false, ...fields };
}

describe("detailTarget and logsTarget: which viewer a Task opens", () => {
  test("a team-up, a role, a loop, an iteration, a plan run and its agent", () => {
    expect(detailTarget(task({ id: "teamup:fxteam-1", kind: "teamup", title: "fx-team" }))).toEqual(TEAM);
    expect(detailTarget(task({ id: "role:fxteam-1:pm", kind: "role", title: "pm", parentId: "teamup:fxteam-1" }))).toEqual({ ...TEAM, taskId: "role:fxteam-1:pm", title: "pm", role: "pm" });
    expect(detailTarget(task({ id: "loop:fxloop-1", kind: "loop", title: "fx-loop" }))).toEqual(LOOP);
    expect(detailTarget(task({ id: "iteration:fxloop-1:2", kind: "iteration", title: "iteration 2", parentId: "loop:fxloop-1" }))).toMatchObject({ kind: "loop", loopId: "fxloop-1" });
    expect(detailTarget(task({ id: "teamrun:fxplan-1", kind: "teamup", title: "fx-plan", external: { runId: "fxplan-1" } }))).toEqual(RUN);
    expect(detailTarget(task({ id: "planagent:fxplan-1:fit#1", kind: "agent", title: "fit#1", parentId: "teamrun:fxplan-1" }))).toMatchObject({ kind: "planrun", runId: "fxplan-1", agent: "fit#1" });
  });

  test("a sub-agent, a run, a job and a role without a team have none", () => {
    for (const one of [task({ id: "agent:a1", kind: "agent" }), task({ id: "workflow:w1", kind: "workflow" }), task({ id: "job:j1", kind: "job" }), task({ id: "role:x", kind: "role" })]) {
      expect(detailTarget(one)).toBeUndefined();
    }
  });

  test("logs of a team-up is its changelog; of a role, the role's page; `taskTarget` hands both out", () => {
    const team = task({ id: "teamup:fxteam-1", kind: "teamup", title: "fx-team" });
    expect(logsTarget(team)).toEqual({ ...TEAM, part: "logs", title: "fx-team log" });
    expect(taskTarget(team, "logs")).toEqual({ ...TEAM, part: "logs", title: "fx-team log" });
    expect(logsTarget(task({ id: "role:fxteam-1:pm", kind: "role", title: "pm", parentId: "teamup:fxteam-1" }))).toMatchObject({ kind: "team", role: "pm" });
    expect(logsTarget(task({ id: "job:j1", kind: "job" }))).toBeUndefined();
  });

  test("loadPlan names the first read of each", () => {
    expect(loadPlan(TEAM)).toMatchObject({ kind: "rpc", method: "teamup.status", params: { session_id: "fxteam-1" } });
    expect(loadPlan({ ...TEAM, part: "logs" })).toMatchObject({ method: "teamup.logs" });
    expect(loadPlan(LOOP)).toMatchObject({ method: "research_loop.status", params: { loop_id: "fxloop-1" } });
    expect(loadPlan(RUN)).toMatchObject({ method: "team.plan_result", params: { run_id: "fxplan-1" } });
  });
});

describe("readTeamTarget: the reads", () => {
  function port(answers: Record<string, unknown>) {
    const asked: Array<[string, unknown]> = [];
    const request = (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      asked.push([method, params]);
      const answer = answers[method];
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    };
    return { asked, request, teamEvents: () => RING as never, planEvents: () => PLAN_RING as never, taskSources: () => ({}) };
  }

  test("a team-up: its status and this console's events", async () => {
    const io = port({ "teamup.status": STATUS });
    const load = await readTeamTarget(io, TEAM);
    expect(io.asked).toEqual([["teamup.status", { session_id: "fxteam-1" }]]);
    expect(load).toMatchObject({ phase: "ready", content: { kind: "team", team: { name: "fx-team", outcome: "iteration 1 done, 1 role failed" } } });
  });

  test("its log asks for the last entries as text", async () => {
    const io = port({ "teamup.logs": { entries: ["one"] } });
    expect(await readTeamTarget(io, { ...TEAM, part: "logs" })).toEqual({ phase: "ready", content: { kind: "text", text: "one" } });
    expect(io.asked).toEqual([["teamup.logs", { session_id: "fxteam-1", limit: TEAM_LOG_LIMIT }]]);
  });

  test("a loop: the live status, then the totals; totals that fail do not hide the loop", async () => {
    const io = port({ "research_loop.status": LOOP_DETAIL, "loops.status": new Error("loops.unavailable") });
    const load = await readTeamTarget(io, LOOP);
    expect(io.asked.map(([method]) => method)).toEqual(["research_loop.status", "loops.status"]);
    expect(load).toMatchObject({ phase: "ready", content: { kind: "loop", loop: { status: "running", hypotheses: null } } });
  });

  test("a loop the server hides asks nothing more and is an error", async () => {
    const io = port({ "research_loop.status": { found: false, message: "No research loop found: fxloop-1" } });
    expect(await readTeamTarget(io, LOOP)).toEqual({ phase: "error", message: "No research loop found: fxloop-1" });
    expect(io.asked.length).toBe(1);
  });

  test("a plan run: its result and this console's events; any other target is not read here", async () => {
    const io = port({ "team.plan_result": PLAN_REPLY });
    expect(await readTeamTarget(io, RUN)).toMatchObject({ phase: "ready", content: { kind: "planrun", run: { status: "partial", agents: [{ agent: "fit#1" }, { agent: "review#1" }] } } });
    expect(readTeamTarget(io, { kind: "file", sid: "s1", title: "f", path: "f" })).toBeUndefined();
  });
});

describe("teamFollowed: read again while it lives", () => {
  test("a running team, loop or plan run is followed; an ended one is not", () => {
    const team = teamView(TEAM, STATUS, [])!;
    expect(teamFollowed({ kind: "team", team })).toBe(true);
    expect(teamFollowed({ kind: "team", team: { ...team, status: "completed" } })).toBe(false);
    expect(teamFollowed({ kind: "planrun", run: planRunView(RUN, PLAN_REPLY, [], undefined)! })).toBe(false);
    expect(teamFollowed({ kind: "text", text: "x" })).toBe(false);
  });
});

describe("the viewers' verbs (audit TEAM-7, TEAM-8, TEAM-9, PRUN-3)", () => {
  const labels = (state: ViewerState): string[] => viewerVerbs(state, { zoomable: false }).map((verb) => verb.label);

  test("a running team: run, pause, stop, report, log, tailor, each role, the id", () => {
    const state = of(TEAM, { kind: "team", team: teamView(TEAM, STATUS, [])! });
    expect(labels(state)).toEqual(["run iteration", "pause", "stop", "report", "logs", "tailor prompts", "open pm", "open cd", "copy team id", "read again"]);
    const run = viewerVerbs(state, { zoomable: false })[0]!.run;
    expect(run).toMatchObject({ kind: "rpc", method: "teamup.run", params: { session_id: "fxteam-1" }, reload: true });
  });

  test("a paused team resumes; an ended one has no verb that steers it", () => {
    const team = teamView(TEAM, STATUS, [])!;
    expect(labels(of(TEAM, { kind: "team", team: { ...team, status: "paused" } }))).toContain("resume");
    expect(labels(of(TEAM, { kind: "team", team: { ...team, status: "completed" } }))).toEqual(["report", "logs", "open pm", "open cd", "copy team id", "read again"]);
  });

  test("a role: talk to it in its own session, copy its prompt, back to the team", () => {
    const target = { ...TEAM, role: "pm" };
    const verbs = viewerVerbs(of(target, { kind: "team", team: teamView(target, STATUS, [])! }), { zoomable: false });
    expect(verbs.map((verb) => verb.label)).toEqual(["talk to pm", "copy prompt", "the whole team", "copy team id", "read again"]);
    expect(verbs[0]!.run).toMatchObject({ kind: "rpc", method: "teamup.spawn_agent_session", params: { session_id: "fxteam-1", role: "pm" }, session: true });
    expect(verbs[2]!.run).toMatchObject({ kind: "open", target: { kind: "team", teamId: "fxteam-1" } });
  });

  test("a loop pauses and stops; a plan run stops while it lives and gives its result path", () => {
    const loop = loopView("fxloop-1", LOOP_DETAIL, LOOP_TOTALS);
    if ("error" in loop) throw new Error(loop.error);
    expect(labels(of(LOOP, { kind: "loop", loop }))).toEqual(["pause", "stop", "copy loop id", "read again"]);
    const run = planRunView(RUN, PLAN_REPLY, [], undefined)!;
    expect(labels(of(RUN, { kind: "planrun", run }))).toEqual(["copy result path", "copy run id", "read again"]);
    const live = viewerVerbs(of(RUN, { kind: "planrun", run: { ...run, status: "running" } }), { zoomable: false })[0]!;
    expect(live.run).toMatchObject({ kind: "rpc", method: "team.plan_cancel", params: { run_id: "fxplan-1" } });
  });

  test("while it loads only the id and read again", () => {
    expect(labels(of(TEAM))).toEqual(["copy team id", "read again"]);
    expect(labels(of(LOOP))).toEqual(["copy loop id", "read again"]);
    expect(labels(of(RUN))).toEqual(["copy run id", "read again"]);
  });
});

describe("what a reply says (audit TEAM-10: never a bare done)", () => {
  test("teamup.run: the iteration that started, or why none did", () => {
    expect(runSaid({ started: true, expected_iteration: 2 })).toBe("iteration 2 started");
    expect(runSaid({ started: false, status: "completed" })).toBe("no iteration started: the team-up is completed");
    expect(runSaid(null)).toBe("no iteration started: the team-up is not running");
  });

  test("a lifecycle verb names the status the server gives, and its words", () => {
    expect(statusSaid("the loop")({ status: "paused", message: "after this iteration" })).toBe("the loop is now paused (after this iteration)");
    expect(statusSaid("the team-up")({})).toBe("the team-up: the server gave no status");
  });

  test("tailor, cancel and talk", () => {
    expect(tailorSaid({ tailored: ["pm"], kept_default: ["cd"] })).toBe("prompts rewritten for pm; default kept for cd");
    expect(tailorSaid({ tailored: [], degraded: "the root role gave no JSON" })).toBe("the roles keep their default prompts: the root role gave no JSON");
    expect(tailorSaid({})).toBe("no prompt was rewritten: the roles keep their default prompts");
    expect(cancelSaid({ ok: false, error: "team.not_found" })).toBe("the plan run was not stopped: team.not_found");
    expect(cancelSaid({ status: "cancelled" })).toBe("the plan run is now stopped");
    expect(talkSaid({ session_id: "fxsess-1", role: "pm", title: "pm of fx-team" })).toBe("talking to pm: its own session (pm of fx-team)");
    expect(talkSaid({})).toBe("no session was opened for that role");
  });
});
