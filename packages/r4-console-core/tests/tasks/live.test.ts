/** `team_event` lines move the Tasks rows (2026-12-24, next-shell parity
 * wave; audit TEAM-2, TEAM-5, TEAM-6, PRUN-1, PRUN-2, LOOP-1). Before:
 * nothing folded an event, the sources kept five fields of a role and seven
 * of a plan run, and a team without a status reply had no role rows. */

import { describe, expect, test } from "bun:test";
import {
  LIVE_LINE_MAX,
  PLAN_AGENTS_MAX,
  type TaskSources,
  type TaskUpsert,
  foldTeamEvent,
  planCounts,
  projectLoop,
  projectPlanRun,
  projectTasks,
  projectTeam, isPartial } from "../../src/tasks";

type Line = Record<string, unknown>;

const TEAM = { session_id: "t1", session_name: "fx-team", iteration: 1, max_iterations: 3 };
const RUN = { run_id: "r1", plan: "fx-plan" };

function fold(lines: readonly Line[], from: TaskSources = {}): TaskSources {
  return lines.reduce<TaskSources>((sources, line) => foldTeamEvent(sources, line), from);
}

function row(tasks: readonly TaskUpsert[], id: string): TaskUpsert | undefined {
  return tasks.find((task) => task.id === id);
}

function teamRows(lines: readonly Line[], from: TaskSources = {}): TaskUpsert[] {
  return projectTasks(fold(lines, from));
}

describe("a team-up's events on its rows (TEAM-2)", () => {
  test("a team that just started is a Task with its roles, before any poll", () => {
    const tasks = teamRows([{ ...TEAM, iteration: 0, kind: "team_started", crew: "hpc", roles: ["pm", "se"] }]);
    expect(tasks.map((task) => [task.id, task.kind, task.state])).toEqual([
      ["teamup:t1", "teamup", "queued"],
      ["role:t1:pm", "role", "queued"],
      ["role:t1:se", "role", "queued"],
    ]);
    expect(row(tasks, "teamup:t1")?.title).toBe("fx-team");
  });

  test("the row says which role works and what it did last", () => {
    const lines = [
      { ...TEAM, kind: "iteration_started" },
      { ...TEAM, kind: "agent_status", role: "pg", status: "thinking" },
    ];
    expect(row(teamRows(lines), "teamup:t1")).toMatchObject({ state: "running", activity: "pg thinking", progress: { n: 1, m: 3 } });
    const call = { ...TEAM, kind: "agent_activity", role: "pg", activity_kind: "tool_call", name: "file_write", preview: '{"path": "src/fit.py"}' };
    const tasks = teamRows([...lines, call]);
    expect(row(tasks, "teamup:t1")?.activity).toBe('pg: file_write {"path": "src/fit.py"}');
    expect(row(tasks, "role:t1:pg")).toMatchObject({ state: "running", activity: 'file_write {"path": "src/fit.py"}' });
  });

  test("a failed tool result and a message are the role's last fact", () => {
    const failed = { ...TEAM, kind: "agent_activity", role: "cd", activity_kind: "tool_result", name: "", status: "error", preview: "lint timed out" };
    const said = { ...TEAM, kind: "agent_message", role: "pm", preview: "Plan:\n  fit per station." };
    const tasks = teamRows([failed, said]);
    expect(row(tasks, "role:t1:cd")?.activity).toBe("failed: lint timed out");
    expect(row(tasks, "role:t1:pm")?.activity).toBe("Plan: fit per station.");
  });

  test("a long preview is one line, cut", () => {
    const tasks = teamRows([{ ...TEAM, kind: "agent_message", role: "pm", preview: "word ".repeat(60) }]);
    const said = row(tasks, "role:t1:pm")?.activity ?? "";
    expect(said.length).toBeLessThanOrEqual(LIVE_LINE_MAX);
    expect(said.endsWith("…")).toBe(true);
  });

  test("the end of a run is the row's outcome, and no role is thinking", () => {
    const lines = [
      { ...TEAM, kind: "agent_status", role: "pm", status: "thinking" },
      { ...TEAM, kind: "run_finished", status: "running", continued: true },
    ];
    const tasks = teamRows(lines);
    expect(row(tasks, "teamup:t1")?.activity).toBe("iteration 1 done, continues");
    expect(row(tasks, "role:t1:pm")?.state).toBe("queued");
  });

  test("role errors and a thrown run are failures in the outcome", () => {
    const errors = { ...TEAM, kind: "run_finished", status: "running", continued: true, errors: [{ role: "cd", error: "x" }, { role: "pg", error: "y" }] };
    expect(row(teamRows([errors]), "teamup:t1")?.activity).toBe("iteration 1 done, 2 roles failed");
    const thrown = { ...TEAM, kind: "run_finished", status: "failed", error_text: "the gateway refused the model" };
    expect(row(teamRows([thrown]), "teamup:t1")).toMatchObject({ state: "failed", activity: "iteration 1 failed: the gateway refused the model" });
  });

  test("a new iteration forgets what the roles said in the last one", () => {
    const lines = [
      { ...TEAM, kind: "agent_message", role: "pm", preview: "old answer" },
      { ...TEAM, iteration: 2, kind: "iteration_started" },
    ];
    expect(fold(lines).teams?.[0]?.fromEvents).toEqual({});
  });

  test("a status reply the poll merges keeps the live facts, and the event keeps the reply's row in step", () => {
    const polled: TaskSources = { teams: [{ session_id: "t1", name: "fx-team", status: "running", iteration: 1, agents: { pm: { role: "pm", status: "idle", current_task: "plan it" } } }] };
    const sources = fold([{ ...TEAM, kind: "agent_status", role: "pm", status: "thinking" }], polled);
    expect(sources.teams?.[0]?.agents?.pm?.status).toBe("thinking");
    expect(row(projectTasks(sources), "role:t1:pm")).toMatchObject({ state: "running", activity: "plan it" });
  });

  test("a line that names no team, an unknown kind and a non-object change nothing", () => {
    const sources: TaskSources = { teams: [] };
    expect(foldTeamEvent(sources, { kind: "team_start_error", error_text: "x" })).toBe(sources);
    expect(foldTeamEvent(sources, { ...TEAM, kind: "hologram" })).toBe(sources);
    expect(foldTeamEvent(sources, "team")).toBe(sources);
  });
});

describe("the fields the sources now keep", () => {
  test("a team listed without a status has its role rows, ended with it (TEAM-6)", () => {
    const tasks = projectTeam({ session_id: "t9", name: "old", status: "completed", iteration: 3, roles: ["pm", "cd"] });
    expect(tasks.map((task) => [task.id, task.state])).toEqual([["teamup:t9", "done"], ["role:t9:pm", "done"], ["role:t9:cd", "done"]]);
  });

  test("a loop's row says its findings (LOOP-1)", () => {
    const loop = { loop_id: "l1", status: "running", phase: "evaluate", current_iteration: 2, max_iterations: 5, research_goal: "why", total_findings: 2 };
    expect(projectLoop(loop)[0]?.activity).toBe("evaluate · 2 findings");
    expect(projectLoop({ ...loop, total_findings: 1 })[0]?.activity).toBe("evaluate · 1 finding");
    expect(projectLoop({ ...loop, total_findings: 0 })[0]?.activity).toBe("evaluate");
  });

  test("a plan run's row has its agents done of started, failures and tokens (PRUN-1)", () => {
    const run = { run_id: "r1", name: "fx-plan", status: "running", phase: "executing", agents: { started: 4, ok: 2, null: 1 }, cost: { tokens: 12_300 } };
    expect(projectPlanRun(run)[0]).toMatchObject({ progress: { n: 2, m: 4 }, activity: "1 failed · 12.3k tok · executing", external: { runId: "r1" } });
  });

  test("an ended plan run keeps its numbers and drops the phase; partial is an end", () => {
    const run = { run_id: "r1", name: "fx-plan", status: "partial", phase: "executing", agents: { started: 2, ok: 1, null: 1 }, cost: { tokens: 900 } };
    const [row] = projectPlanRun(run);
    expect(row).toMatchObject({ state: "done", activity: "partial · 1 failed · 900 tok", progress: { n: 1, m: 2 } });
    // 2026-12-25: it did a part of its work, so its mark is not the tick.
    const partial = { kind: "teamup", state: "done", activity: row?.activity ?? undefined } as const;
    expect(isPartial(partial)).toBe(true);
    expect(isPartial({ ...partial, activity: "900 tok" })).toBe(false);
    expect(isPartial({ ...partial, activity: "partially done" })).toBe(false);
  });
});

describe("a plan run's events (PRUN-2)", () => {
  const started = [
    { ...RUN, kind: "plan_started", emitted_at: "2026-12-24T00:00:00Z" },
    { ...RUN, kind: "phase", phase: "executing" },
    { ...RUN, kind: "agent_started", agent: "fit#1", model: "fixture-model", emitted_at: "2026-12-24T00:00:01Z" },
    { ...RUN, kind: "agent_started", agent: "review#1", emitted_at: "2026-12-24T00:00:02Z" },
  ];

  test("a run nobody listed yet is a Task, and its agents are its children", () => {
    const tasks = teamRows(started);
    expect(tasks.map((task) => [task.id, task.kind, task.parentId ?? "", task.state])).toEqual([
      ["teamrun:r1", "teamup", "", "running"],
      ["planagent:r1:fit#1", "agent", "teamrun:r1", "running"],
      ["planagent:r1:review#1", "agent", "teamrun:r1", "running"],
    ]);
    expect(row(tasks, "teamrun:r1")).toMatchObject({ title: "fx-plan", progress: { n: 0, m: 2 }, activity: "executing", startedAt: Date.parse("2026-12-24T00:00:00Z") });
  });

  test("an agent's rounds, tools and result are its row's words", () => {
    const round = { ...RUN, kind: "agent_round", agent: "fit#1", round: 2, input_tokens: 900, output_tokens: 300 };
    expect(row(teamRows([...started, round]), "planagent:r1:fit#1")?.activity).toBe("round 2 · 1.2k tok");
    const tool = { ...RUN, kind: "agent_tool", agent: "fit#1", tool: "python_exec", state: "running" };
    expect(row(teamRows([...started, tool]), "planagent:r1:fit#1")?.activity).toBe("python_exec running");
    const result = { ...RUN, kind: "agent_result", agent: "fit#1", tokens: 1200, preview: "the fit converged", emitted_at: "2026-12-24T00:00:09Z" };
    expect(row(teamRows([...started, result]), "planagent:r1:fit#1")).toMatchObject({ state: "done", activity: "the fit converged", endedAt: Date.parse("2026-12-24T00:00:09Z") });
  });

  test("a failed and a cancelled agent say why, and count as failed", () => {
    const failed = { ...RUN, kind: "agent_failed", agent: "fit#1", reason: "no answer", refused_tools: ["shell_exec"], tokens: 100 };
    const cancelled = { ...RUN, kind: "agent_cancelled", agent: "review#1" };
    const sources = fold([...started, failed, cancelled]);
    const tasks = projectTasks(sources);
    expect(row(tasks, "planagent:r1:fit#1")).toMatchObject({ state: "failed", activity: "no answer · refused shell_exec" });
    expect(row(tasks, "planagent:r1:review#1")?.state).toBe("stopped");
    expect(planCounts(sources.plans![0]!)).toEqual({ started: 2, ok: 0, failed: 2, tokens: 100 });
  });

  test("the row's counts are the larger of the list's and the events'", () => {
    const listed: TaskSources = { plans: [{ run_id: "r1", name: "fx-plan", status: "running", agents: { started: 5, ok: 3, null: 0 }, cost: { tokens: 5000 } }] };
    const result = { ...RUN, kind: "agent_result", agent: "fit#1", tokens: 1200, preview: "ok" };
    expect(planCounts(fold([result], listed).plans![0]!)).toEqual({ started: 5, ok: 3, failed: 0, tokens: 5000 });
  });

  test("a gate, the budget and the end are the run's line", () => {
    const gate = { ...RUN, kind: "gate_requested", gate: "submit", prompt: "submit 4 jobs?" };
    expect(row(teamRows([...started, gate]), "teamrun:r1")?.activity).toBe("gate submit asks you: submit 4 jobs?");
    const answered = { ...RUN, kind: "gate_answered", gate: "submit", approved: true };
    expect(row(teamRows([...started, gate, answered]), "teamrun:r1")?.activity).toBe("gate submit approved");
    expect(row(teamRows([...started, { ...RUN, kind: "budget_warning" }]), "teamrun:r1")?.activity).toBe("80% of the token budget spent");
    const end = { ...RUN, kind: "plan_finished", status: "failed", error: "no steps", spent_tokens: 700 };
    const tasks = teamRows([...started, end]);
    expect(row(tasks, "teamrun:r1")).toMatchObject({ state: "failed", activity: "no steps" });
    expect(row(tasks, "planagent:r1:fit#1")?.state).toBe("stopped");
  });

  test("the newest agents are kept, never more than the cap", () => {
    const many = Array.from({ length: PLAN_AGENTS_MAX + 3 }, (_, n) => ({ ...RUN, kind: "agent_started", agent: `a#${n}` }));
    const agents = fold(many).plans?.[0]?.fromEvents?.agents ?? [];
    expect(agents.length).toBe(PLAN_AGENTS_MAX);
    expect(agents.at(-1)?.agent).toBe(`a#${PLAN_AGENTS_MAX + 2}`);
  });

  test("a crew's plan that started is named by its template", () => {
    const tasks = teamRows([{ kind: "crew_plan_started", run_id: "r7", crew: "review", template: "paper-review", status: "running", started: true }]);
    expect(row(tasks, "teamrun:r7")).toMatchObject({ title: "paper-review", state: "running" });
  });
});
