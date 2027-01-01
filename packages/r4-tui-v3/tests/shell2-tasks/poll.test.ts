/** Lane UX-S4, task s4-08: the restart rebuild (what to fetch, how a reply
 * is folded, the ops of a poll). */

import { describe, expect, test } from "bun:test";

import { type TaskSources, foldTeamEvent, renderTaskLines, taskIds } from "../../../r4-console-core/src/tasks/index";
import { type ViewState, applyOps, emptyViewState, sessionView, tasksOf } from "../../../r4-console-core/src/view/index";
import { PLAN_UNLISTED_MAX, detailRequests, foldReply, listRequests, pollOps } from "../../src/shell2/tasks/poll";
import { POLL_DETAIL_MAX, POLL_TIMEOUT_MS } from "../../src/shell2/tasks/types";
import { Log, NOW, fold } from "./fixtures";

const TEAM = { session_id: "tu-1", name: "paper-review", status: "running", iteration: 1, max_iterations: 3 };
const TEAM_DONE = { session_id: "tu-0", name: "old-review", status: "completed", iteration: 3, max_iterations: 3 };
const TEAM_STATUS = {
  ...TEAM,
  iteration: 2,
  agents: { reviewer: { role: "reviewer", status: "thinking", current_task: "read the fit" }, writer: { role: "writer", status: "idle" } },
};
const LOOP = { loop_id: "lp-9", status: "running", phase: "experiment", current_iteration: 4, max_iterations: 10, research_goal: "tune the rate" };
const LOOP_DONE = { loop_id: "lp-1", status: "completed", current_iteration: 5, max_iterations: 5, research_goal: "old goal" };
const RUN = { execution_id: "ex-3", workflow_name: "fit", status: "running", started_at: 1_795_000_000, steps: [{ name: "fetch", status: "completed" }, { name: "train", status: "running" }] };
const RUN_DONE = { execution_id: "ex-1", workflow_name: "fit", status: "completed", started_at: 1_794_000_000, finished_at: 1_794_000_600 };

function req(method: string, params: Record<string, string | number> = {}) {
  return { method, params, timeoutMs: POLL_TIMEOUT_MS };
}

describe("listRequests", () => {
  test("the first fetch reads both live stores and both raw owner inventories", () => {
    expect(listRequests()).toEqual([
      req("teamup.list"),
      req("loops.list"),
      req("workflow.executions.list", { limit: 50 }),
      req("jobs.durable.list", { limit: 50 }),
      req("team.runs"),
    ]);
  });
});

describe("team.runs (shell2 parity G8, 2026-12-04)", () => {
  const PLAN = { kind: "plan", run_id: "plan-7", name: "survey", status: "running", phase: "agents" };

  test("a plan run folds to a teamup Task carrying its run id; a team row is teamup.list's", () => {
    const sources = foldReply({}, req("team.runs"), { runs: [PLAN, { kind: "team", run_id: "tu-1" }, { kind: "plan" }, PLAN], count: 3 });
    expect(sources.plans).toEqual([PLAN]);
    const ops = pollOps(undefined, "s1", sources, NOW);
    const task = ops.map((op) => op.task).find((one) => one.id === taskIds.teamRun("plan-7"));
    expect(task).toMatchObject({ kind: "teamup", title: "survey", state: "running", external: { runId: "plan-7" } });
  });

  test("a reply without runs leaves the plans; a finished run is not polled for detail", () => {
    const sources: TaskSources = { plans: [PLAN] };
    expect(foldReply(sources, req("team.runs"), { error: "no executor" })).toBe(sources);
    expect(detailRequests({ plans: [PLAN] })).toEqual([]);
  });

  test("a plan run the list no longer names is retired like any polled team-up", () => {
    const base: ViewState = fold(new Log("s1"));
    const state = applyOps(base, pollOps(sessionView(base, "s1"), "s1", { plans: [PLAN] }, NOW));
    expect(tasksOf(sessionView(state, "s1")!).map((task) => task.id)).toContain(taskIds.teamRun("plan-7"));
    const ops = pollOps(sessionView(state, "s1"), "s1", { plans: [] }, NOW + 1);
    expect(ops.map((op) => [op.task.id, op.task.state])).toEqual([[taskIds.teamRun("plan-7"), "stopped"]]);
  });
});

describe("a plan run's events and the list (2026-12-24, audit PRUN-1, PRUN-2)", () => {
  const PLAN = { kind: "plan", run_id: "plan-7", name: "survey", status: "running", phase: "agents", agents: { started: 2, ok: 0, null: 0 } };
  const STARTED = { run_id: "plan-7", plan: "survey", kind: "agent_started", agent: "fit#1" };
  const RESULT = { run_id: "plan-7", plan: "survey", kind: "agent_result", agent: "fit#1", tokens: 1200, preview: "the fit converged" };

  function ids(sources: TaskSources): string[] {
    return pollOps(undefined, "s1", sources, NOW).map((op) => op.task.id);
  }

  test("the agents the events named are child Tasks, and a later list keeps them", () => {
    const listed = foldReply({}, req("team.runs"), { runs: [PLAN] });
    const seen = [STARTED, RESULT].reduce<TaskSources>((sources, line) => foldTeamEvent(sources, line), listed);
    expect(ids(seen)).toEqual([taskIds.teamRun("plan-7"), taskIds.planAgent("plan-7", "fit#1")]);
    const again = foldReply(seen, req("team.runs"), { runs: [{ ...PLAN, live: true, agents: { started: 2, ok: 1, null: 0 } }] });
    expect(ids(again)).toEqual([taskIds.teamRun("plan-7"), taskIds.planAgent("plan-7", "fit#1")]);
    const agent = pollOps(undefined, "s1", again, NOW).map((op) => op.task)[1];
    expect(agent).toMatchObject({ kind: "agent", parentId: taskIds.teamRun("plan-7"), state: "done", activity: "the fit converged" });
  });

  test("a run only the events named survives the lists that do not have it yet, then goes", () => {
    let sources = foldTeamEvent({}, { run_id: "plan-9", plan: "new", kind: "plan_started" });
    for (let n = 0; n < PLAN_UNLISTED_MAX; n += 1) {
      sources = foldReply(sources, req("team.runs"), { runs: [] });
      expect(sources.plans?.map((run) => run.run_id)).toEqual(["plan-9"]);
    }
    expect(foldReply(sources, req("team.runs"), { runs: [] }).plans).toEqual([]);
  });

  test("a run the list has again starts counting anew; a run no event named is dropped at once", () => {
    let sources = foldTeamEvent({}, { run_id: "plan-7", plan: "survey", kind: "plan_started" });
    sources = foldReply(sources, req("team.runs"), { runs: [] });
    sources = foldReply(sources, req("team.runs"), { runs: [PLAN] });
    expect(sources.plans?.[0]?.fromEvents?.unlisted).toBe(0);
    expect(foldReply({ plans: [PLAN] }, req("team.runs"), { runs: [] }).plans).toEqual([]);
  });

  test("the agents of a run the list dropped are retired with it", () => {
    const seen = [STARTED].reduce<TaskSources>((sources, line) => foldTeamEvent(sources, line), { plans: [PLAN] });
    const base: ViewState = fold(new Log("s1"));
    const state = applyOps(base, pollOps(sessionView(base, "s1"), "s1", seen, NOW));
    const ops = pollOps(sessionView(state, "s1"), "s1", { plans: [] }, NOW + 1);
    expect(ops.map((op) => [op.task.id, op.task.state])).toEqual([
      [taskIds.teamRun("plan-7"), "stopped"],
      [taskIds.planAgent("plan-7", "fit#1"), "stopped"],
    ]);
  });
});

describe("research_loop.status (2026-12-24, audit LOOP-2)", () => {
  const DETAIL = {
    type: "research_loop_status",
    loop_id: "lp-9",
    status: "running",
    phase: null,
    research_goal: null,
    current_iteration: 4,
    max_iterations: 10,
    tracks: [{ track_id: "h1", status: "active", hypothesis: "a smaller rate", turns: 3 }],
    max_tracks: 2,
    recent_iterations: [{ iteration_number: 4, status: "running", phase: "experiment", hypothesis: "a smaller rate" }],
  };

  test("its iterations become the loop's child rows; a null says nothing", () => {
    const sources = foldReply({ loops: [LOOP] }, req("research_loop.status"), DETAIL);
    expect(sources.loops?.[0]).toMatchObject({ phase: "experiment", research_goal: "tune the rate", max_tracks: 2 });
    const tasks = pollOps(undefined, "s1", sources, NOW).map((op) => op.task);
    expect(tasks.map((task) => [task.id, task.kind])).toEqual([[taskIds.loop("lp-9"), "loop"], [taskIds.iteration("lp-9", 4), "iteration"]]);
  });

  test("a loop the server hides, and a detail of an unknown loop without a status, change nothing", () => {
    const sources: TaskSources = { loops: [LOOP] };
    expect(foldReply(sources, req("research_loop.status"), { loop_id: "lp-9", found: false, status: "not_found", message: "no such loop" })).toBe(sources);
    expect(foldReply(sources, req("research_loop.status"), { loop_id: "lp-77", status: null, recent_iterations: [] })).toBe(sources);
    expect(foldReply({}, req("research_loop.status"), { ...DETAIL, loop_id: "lp-77" }).loops?.map((loop) => loop.loop_id)).toEqual(["lp-77"]);
  });
});

describe("detailRequests", () => {
  test("nothing known, nothing asked", () => {
    expect(detailRequests({})).toEqual([]);
  });

  test("one request per row that has not ended: teams, loops, runs", () => {
    const sources: TaskSources = { teams: [TEAM_DONE, TEAM], loops: [LOOP, LOOP_DONE], workflows: [RUN_DONE, RUN] };
    expect(detailRequests(sources)).toEqual([
      req("teamup.status", { session_id: "tu-1" }),
      req("loops.status", { loop_id: "lp-9" }),
      // 2026-12-24 (audit LOOP-2): the iterations and tracks of a live loop.
      req("research_loop.status", { loop_id: "lp-9" }),
      req("workflow.detail", { execution_id: "ex-3" }),
    ]);
  });

  test("what ended is not asked about again", () => {
    expect(detailRequests({ teams: [TEAM_DONE], loops: [LOOP_DONE], workflows: [RUN_DONE] })).toEqual([]);
  });

  test("a run the store marked stale is over", () => {
    expect(detailRequests({ workflows: [{ ...RUN, _stale: true }] })).toEqual([]);
  });

  test("at most a handful per kind in one poll, the first ones", () => {
    const loops = Array.from({ length: POLL_DETAIL_MAX + 4 }, (_, n) => ({ ...LOOP, loop_id: `lp-${n}` }));
    const teams = Array.from({ length: POLL_DETAIL_MAX + 1 }, (_, n) => ({ ...TEAM, session_id: `tu-${n}` }));
    const requests = detailRequests({ teams, loops });
    expect(requests).toHaveLength(3 * POLL_DETAIL_MAX);
    expect(requests[0]).toEqual(req("teamup.status", { session_id: "tu-0" }));
    expect(requests[POLL_DETAIL_MAX - 1]).toEqual(req("teamup.status", { session_id: `tu-${POLL_DETAIL_MAX - 1}` }));
    expect(requests[POLL_DETAIL_MAX]).toEqual(req("loops.status", { loop_id: "lp-0" }));
    expect(requests[2 * POLL_DETAIL_MAX]).toEqual(req("research_loop.status", { loop_id: "lp-0" }));
  });

  test("agents are not polled here; durable jobs use their bridge detail", () => {
    const sources: TaskSources = { agents: [{ id: "a1", state: "running" }], jobs: [{ id: "j1", status: "running" }] };
    expect(detailRequests(sources)).toEqual([req("get_job", { job_id: "j1" })]);
  });
});

describe("foldReply: the lists", () => {
  test("teamup.list fills the teams", () => {
    const out = foldReply({}, req("teamup.list"), { sessions: [TEAM_DONE, TEAM], count: 2 });
    expect(out).toEqual({ teams: [TEAM_DONE, TEAM] });
  });

  test("loops.list fills the loops", () => {
    expect(foldReply({}, req("loops.list"), { loops: [LOOP], count: 1 })).toEqual({ loops: [LOOP] });
  });

  test("a list row is merged over what a status said, so the roles stay", () => {
    const sources: TaskSources = { teams: [TEAM_STATUS] };
    const out = foldReply(sources, req("teamup.list"), { sessions: [{ ...TEAM, iteration: 3 }] });
    expect(out.teams).toEqual([{ ...TEAM_STATUS, iteration: 3 }]);
    expect(sources.teams).toEqual([TEAM_STATUS]);
  });

  test("a loop keeps its iterations and times over a list", () => {
    const detailed = { ...LOOP, started_at: "2026-11-24T00:00:00Z", recent_iterations: [{ iteration_number: 4, status: "running" }] };
    const out = foldReply({ loops: [detailed] }, req("loops.list"), { loops: [{ ...LOOP, current_iteration: 5 }] });
    expect(out.loops).toEqual([{ ...detailed, current_iteration: 5 }]);
  });

  test("a list takes the server's order and drops what it no longer lists", () => {
    const out = foldReply({ teams: [TEAM, TEAM_DONE] }, req("teamup.list"), { sessions: [TEAM_DONE] });
    expect(out.teams).toEqual([TEAM_DONE]);
  });

  test("a list leaves the other kinds alone", () => {
    const sources: TaskSources = { loops: [LOOP], workflows: [RUN], agents: [{ id: "a1", state: "running" }], jobs: [{ id: "j1", status: "running" }] };
    const out = foldReply(sources, req("teamup.list"), { sessions: [TEAM] });
    expect(out.loops).toBe(sources.loops!);
    expect(out.workflows).toBe(sources.workflows!);
    expect(out.agents).toBe(sources.agents!);
    expect(out.jobs).toBe(sources.jobs!);
  });

  test("rows without an id are dropped", () => {
    const rows = [TEAM, { name: "no id" }, { session_id: "" }, { session_id: 7 }, null, "tu-9", [TEAM]];
    expect(foldReply({}, req("teamup.list"), { sessions: rows }).teams).toEqual([TEAM]);
    expect(foldReply({}, req("loops.list"), { loops: [{ status: "running" }, LOOP] }).loops).toEqual([LOOP]);
  });

  test("an empty list empties the kind", () => {
    expect(foldReply({ teams: [TEAM] }, req("teamup.list"), { sessions: [] })).toEqual({ teams: [] });
  });
});

describe("foldReply: the details", () => {
  test("teamup.status replaces its team in place", () => {
    const sources: TaskSources = { teams: [TEAM_DONE, TEAM] };
    const out = foldReply(sources, req("teamup.status", { session_id: "tu-1" }), TEAM_STATUS);
    expect(out.teams).toEqual([TEAM_DONE, TEAM_STATUS]);
    expect(out.teams![0]).toBe(sources.teams![0]!);
  });

  test("a status of a team nobody listed is appended", () => {
    expect(foldReply({ teams: [TEAM_DONE] }, req("teamup.status"), TEAM_STATUS).teams).toEqual([TEAM_DONE, TEAM_STATUS]);
    expect(foldReply({}, req("teamup.status"), TEAM_STATUS).teams).toEqual([TEAM_STATUS]);
  });

  test("loops.status is merged over its loop", () => {
    const status = { loop_id: "lp-9", status: "paused", started_at: "2026-11-24T00:00:00Z", recent_iterations: [{ iteration_number: 4 }] };
    const out = foldReply({ loops: [LOOP] }, req("loops.status", { loop_id: "lp-9" }), status);
    expect(out.loops).toEqual([{ ...LOOP, ...status }]);
  });

  test("workflow.detail brings a run into the sources, and updates it", () => {
    const first = foldReply({}, req("workflow.detail", { execution_id: "ex-3" }), { execution: RUN });
    expect(first).toEqual({ workflows: [RUN] });
    const second = foldReply(first, req("workflow.detail", { execution_id: "ex-3" }), { execution: { ...RUN, status: "completed" } });
    expect(second.workflows).toEqual([{ ...RUN, status: "completed" }]);
    expect(first.workflows).toEqual([RUN]);
  });

  test("a second run is appended after the first", () => {
    const out = foldReply({ workflows: [RUN] }, req("workflow.detail"), { execution: RUN_DONE });
    expect(out.workflows).toEqual([RUN, RUN_DONE]);
  });
});

describe("foldReply: what it does not understand", () => {
  const sources: TaskSources = { teams: [TEAM], loops: [LOOP], workflows: [RUN] };

  test("another method leaves the sources as they are", () => {
    expect(foldReply(sources, req("workflow.list"), { workflows: [] })).toBe(sources);
    expect(foldReply(sources, req("toString"), {})).toBe(sources);
    expect(foldReply(sources, req(""), { sessions: [] })).toBe(sources);
  });

  test("a result that is no object leaves them as they are", () => {
    for (const result of [null, undefined, "error", 7, [TEAM], true]) {
      expect(foldReply(sources, req("teamup.list"), result)).toBe(sources);
      expect(foldReply(sources, req("teamup.status"), result)).toBe(sources);
    }
  });

  test("a reply without its rows or its id leaves them as they are", () => {
    expect(foldReply(sources, req("teamup.list"), { count: 0 })).toBe(sources);
    expect(foldReply(sources, req("teamup.list"), { sessions: "none" })).toBe(sources);
    expect(foldReply(sources, req("loops.list"), {})).toBe(sources);
    expect(foldReply(sources, req("teamup.status"), { name: "x" })).toBe(sources);
    expect(foldReply(sources, req("teamup.status"), { session_id: "" })).toBe(sources);
    expect(foldReply(sources, req("loops.status"), { status: "running" })).toBe(sources);
    expect(foldReply(sources, req("workflow.detail"), { execution: null })).toBe(sources);
    expect(foldReply(sources, req("workflow.detail"), { execution: { status: "running" } })).toBe(sources);
    expect(foldReply(sources, req("workflow.detail"), RUN)).toBe(sources);
  });
});

describe("pollOps", () => {
  const SOURCES: TaskSources = { teams: [TEAM_STATUS], loops: [LOOP], workflows: [RUN] };

  function withSession(): ViewState {
    return fold(new Log("s1"));
  }

  test("the first fetch after a launch builds the whole tree", () => {
    const state = withSession();
    const view = sessionView(state, "s1")!;
    const ops = pollOps(view, "s1", SOURCES, NOW);
    expect(ops.length).toBeGreaterThan(0);
    expect(ops.every((op) => op.op === "task.upsert" && op.sid === "s1" && op.at === NOW && op.v === 1)).toBe(true);
    expect(ops.map((op) => op.seq)).toEqual(ops.map((_, index) => view.lastSeq + index + 1));
    const ids = ops.map((op) => op.task.id);
    for (const id of [taskIds.teamup("tu-1"), taskIds.role("tu-1", "reviewer"), taskIds.loop("lp-9"), taskIds.workflow("ex-3"), taskIds.step("ex-3", "train")]) {
      expect(ids).toContain(id);
    }
    const after = applyOps(state, ops);
    expect(tasksOf(sessionView(after, "s1")!)).toHaveLength(ops.length);
  });

  test("a poll that brings nothing new gives no op", () => {
    const state = withSession();
    const after = applyOps(state, pollOps(sessionView(state, "s1"), "s1", SOURCES, NOW));
    expect(pollOps(sessionView(after, "s1"), "s1", SOURCES, NOW + 5000)).toEqual([]);
  });

  test("only what changed is sent", () => {
    const state = withSession();
    const after = applyOps(state, pollOps(sessionView(state, "s1"), "s1", SOURCES, NOW));
    const moved: TaskSources = { ...SOURCES, loops: [{ ...LOOP, current_iteration: 5 }] };
    const ops = pollOps(sessionView(after, "s1"), "s1", moved, NOW + 5000);
    expect(ops.length).toBeGreaterThan(0);
    expect(ops.every((op) => op.task.id.includes("lp-9"))).toBe(true);
    expect(ops[0]!.seq).toBe(sessionView(after, "s1")!.lastSeq + 1);
  });

  test("the tree a restart builds equals the tree built live", () => {
    const live = applyOps(withSession(), pollOps(sessionView(withSession(), "s1"), "s1", { teams: [TEAM], loops: [LOOP] }, NOW));
    const live2 = applyOps(live, pollOps(sessionView(live, "s1"), "s1", SOURCES, NOW));
    const restarted = applyOps(withSession(), pollOps(sessionView(withSession(), "s1"), "s1", SOURCES, NOW));
    const options = { now: NOW + 1000, focusSid: "s1" };
    // Roots of one rank keep their arrival order, and a run that was
    // tracked later arrived later: the same rows, compared without order.
    const rows = (state: ViewState): string[] => renderTaskLines(state, 80, options).sort();
    expect(rows(restarted)).toEqual(rows(live2));
    expect(rows(restarted).length).toBeGreaterThan(3);
    expect(tasksOf(sessionView(restarted, "s1")!).map((task) => task.id).sort()).toEqual(tasksOf(sessionView(live2, "s1")!).map((task) => task.id).sort());
  });

  test("without a view every Task is new and seq counts from 1", () => {
    const ops = pollOps(undefined, "s9", { loops: [LOOP] }, NOW);
    expect(ops.length).toBeGreaterThan(0);
    expect(ops[0]!.seq).toBe(1);
    expect(ops[0]!.sid).toBe("s9");
    expect(applyOps(emptyViewState(), ops)).toBeDefined();
  });

  test("agents of the sources are left to the wire projection", () => {
    const sources: TaskSources = { agents: [{ id: "a1", state: "running" }] };
    expect(pollOps(undefined, "s1", sources, NOW)).toEqual([]);
  });

  test("nothing known, no op", () => {
    expect(pollOps(sessionView(withSession(), "s1"), "s1", {}, NOW)).toEqual([]);
  });
});
