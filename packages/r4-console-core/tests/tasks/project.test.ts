/**
 * Store rows → `task.upsert` (lane UX-T1): the recorded team-up, workflow
 * and sub-agent project to the plan's Task shape, a poll that repeats emits
 * nothing, and the tree a restart rebuilds from one fetch equals the tree a
 * console built live.
 */

import { describe, expect, test } from "bun:test";

import {
  GATE_ACTIVITY,
  taskVerbIds,
  type TaskUpsert,
  agentsBySession,
  changedUpserts,
  headerAttention,
  projectAgent,
  projectJob,
  projectLoop,
  projectTasks,
  projectTeam,
  projectTeamRun,
  projectWorkflow,
  renderTaskLines,
  taskIds,
  taskTree,
  taskUpsertOps,
} from "../../src/tasks";
import { TASK_KINDS, applyOps, emptyViewState, tasksOf } from "../../src/view";
import { Log, MIN, SEC, T0, fold, outline, viewOf } from "./helpers";
import { FX_SID, type Poll, fxRichAgent, fxWorkLog, fxWorkPolls } from "./recording";

function byId(tasks: readonly TaskUpsert[]): Record<string, TaskUpsert> {
  return Object.fromEntries(tasks.map((task) => [task.id, task]));
}

function last<T>(items: readonly T[]): T {
  return items[items.length - 1] as T;
}

describe("projectTeam", () => {
  const polls = fxWorkPolls().filter((poll) => poll.tasks[0]?.kind === "teamup");

  test("the recorded team-up is one teamup Task with its four roles below it", () => {
    const tasks = last(polls).tasks;
    expect(tasks.map((task) => task.id)).toEqual([
      "teamup:fxteam-0001",
      "role:fxteam-0001:pm",
      "role:fxteam-0001:se",
      "role:fxteam-0001:pg",
      "role:fxteam-0001:cd",
    ]);
    expect(tasks.slice(1).every((task) => task.parentId === "teamup:fxteam-0001" && task.kind === "role")).toBe(true);
    expect(tasks[0]).toMatchObject({ kind: "teamup", title: "fx-residual-team", state: "running", progress: { n: 1, m: 3 } });
  });

  test("a created team is queued; a role in error failed with its last error", () => {
    expect(polls[0]?.tasks[0]).toMatchObject({ state: "queued", progress: { n: 0, m: 3 } });
    const cd = byId(last(polls).tasks)["role:fxteam-0001:cd"];
    expect(cd).toMatchObject({ state: "failed", activity: "lint timed out after 60s", endedAt: T0 + 2100 });
  });

  test("an idle role waits in a live team and ends with an ended team", () => {
    const team = { session_id: "t", name: "t", iteration: 2, max_iterations: 2, agents: { a: { role: "a", status: "idle" } } };
    const stateIn = (status: string) => projectTeam({ ...team, status })[1]?.state;
    expect(["running", "completed", "failed", "cancelled"].map(stateIn)).toEqual(["queued", "done", "stopped", "stopped"]);
  });

  test("a list row without agents is the team-up alone, without invented progress", () => {
    const tasks = projectTeam({ session_id: "t9", name: "", status: "paused", iteration: 1, max_iterations: null });
    expect(tasks).toEqual([
      { id: "teamup:t9", kind: "teamup", title: "t9", state: "sleeping", steerable: false, activity: null, progress: null, endedAt: null },
    ]);
  });
});

describe("projectWorkflow", () => {
  const polls = fxWorkPolls().filter((poll) => poll.tasks[0]?.kind === "workflow");

  test("the five recorded reads walk the four steps to done", () => {
    const heads = polls.map((poll) => poll.tasks[0] as TaskUpsert);
    expect(heads.map((head) => `${head.state} ${head.progress?.n}/${head.progress?.m} ${head.activity}`)).toEqual([
      "running 0/4 pick",
      "running 1/4 fit",
      "running 2/4 review",
      "running 3/4 report",
      "done 4/4 null",
    ]);
  });

  test("steps keep the run's order, with the run as parent", () => {
    const tasks = polls[1]?.tasks ?? [];
    expect(tasks.slice(1).map((task) => `${task.id} ${task.state}`)).toEqual([
      "step:fxwf-run-0004:pick done",
      "step:fxwf-run-0004:fit running",
      "step:fxwf-run-0004:review queued",
      "step:fxwf-run-0004:report queued",
    ]);
    expect(tasks.slice(1).every((task) => task.parentId === "workflow:fxwf-run-0004")).toBe(true);
  });

  test("epoch seconds become milliseconds; only an ended run has an end", () => {
    expect(polls[0]?.tasks[0]).toMatchObject({ startedAt: 1763942400000, endedAt: null, external: { runId: "fxwf-run-0004" } });
    expect(last(polls).tasks[0]).toMatchObject({ startedAt: 1763942400000, endedAt: 1763943240000 });
  });

  test("a failed run says its error; a skipped step was stopped", () => {
    const steps = [{ name: "a", status: "failed" }, { name: "b", status: "skipped" }, { name: "c" }];
    const tasks = projectWorkflow({ execution_id: "x", workflow_name: null, status: "failed", error: "step a: exit 2", steps });
    // Step c never started: nothing is left queued below a run that ended.
    expect(tasks.map((task) => task.state)).toEqual(["failed", "failed", "stopped", "stopped"]);
    expect(tasks[0]).toMatchObject({ title: "x", activity: "step a: exit 2" });
  });
});

describe("projectWorkflow: identity, true totals and gates (lane runs, 2026-12-24)", () => {
  const run = { execution_id: "r1", workflow_name: "fit", status: "running" };

  test("WJ-09: the title is name@version; a run without a version keeps the bare name", () => {
    expect(projectWorkflow({ ...run, workflow_version: "1.2.0" })[0]?.title).toBe("fit@1.2.0");
    expect(projectWorkflow(run)[0]?.title).toBe("fit");
    expect(projectWorkflow({ ...run, workflow_version: "" })[0]?.title).toBe("fit");
    expect(projectWorkflow({ ...run, workflow_name: null, workflow_version: "1.2.0" })[0]?.title).toBe("r1");
  });

  test("WJ-09: the total is the record's own steps_total, not the steps listed so far (a 5-step run read 2/3)", () => {
    const steps = [{ name: "a", status: "succeeded" }, { name: "b", status: "succeeded" }, { name: "c", status: "running" }];
    expect(projectWorkflow({ ...run, steps, steps_total: 5 })[0]).toMatchObject({ progress: { n: 2, m: 5 }, activity: "c" });
    // No total, or one smaller than what is listed: the steps listed.
    expect(projectWorkflow({ ...run, steps })[0]?.progress).toEqual({ n: 2, m: 3 });
    expect(projectWorkflow({ ...run, steps, steps_total: 2 })[0]?.progress).toEqual({ n: 2, m: 3 });
    // A list row has no steps yet: the record's own counts.
    expect(projectWorkflow({ ...run, steps_total: 5, steps_done: 2 })[0]?.progress).toEqual({ n: 2, m: 5 });
    expect(projectWorkflow(run)[0]?.progress).toBeNull();
  });

  test("the steps are read where the viewer reads them: results.steps as a list or a map, when the record has no steps list", () => {
    const list = projectWorkflow({ ...run, results: { steps: [{ name: "a", status: "succeeded" }, { name: "b", status: "running" }] } });
    expect(list.map((task) => `${task.id} ${task.state}`)).toEqual(["workflow:r1 running", "step:r1:a done", "step:r1:b running"]);
    const map = projectWorkflow({ ...run, results: { steps: { a: { status: "succeeded" }, junk: 3, b: { status: "failed", error: "exit 2" } } } });
    expect(map.slice(1).map((task) => `${task.title} ${task.state} ${task.activity}`)).toEqual(["a done null", "b failed exit 2"]);
    // The live list wins over results; a steps value of another shape gives no step and does not throw.
    expect(projectWorkflow({ ...run, steps: [{ name: "x" }], results: { steps: [{ name: "y" }] } }).slice(1).map((task) => task.title)).toEqual(["x"]);
    expect(projectWorkflow({ ...run, steps: "nope" as never })).toHaveLength(1);
    expect(projectWorkflow({ ...run, steps: { a: { status: "running" } } as never }).slice(1).map((task) => task.title)).toEqual(["a"]);
  });

  test("WJ-04: a step parked at a manual gate says so on its row and on its run's row", () => {
    const tasks = projectWorkflow({ ...run, status: "waiting_approval", steps: [{ name: "a", status: "succeeded" }, { name: "train", status: "waiting_approval" }] });
    expect(tasks[0]).toMatchObject({ state: "waiting", activity: `${GATE_ACTIVITY} at train` });
    expect(tasks[2]).toMatchObject({ id: "step:r1:train", state: "waiting", activity: GATE_ACTIVITY });
    // The row carries what the verb table needs to offer approve and reject.
    expect(taskVerbIds({ kind: "step", steerable: false, state: "waiting", activity: tasks[2]?.activity ?? undefined }).slice(2, 4)).toEqual(["approve", "reject"]);
    // 2026-12-25: a run the server parks, whose record lists no such step, still says so.
    expect(projectWorkflow({ ...run, status: "waiting_approval", steps: [] })[0]).toMatchObject({ state: "waiting", activity: GATE_ACTIVITY });
    // A step that waits for another reason is not a gate.
    expect(projectWorkflow({ ...run, steps: [{ name: "a", status: "paused" }] })[1]?.activity).toBeNull();
  });
});

describe("projectJob: venue and attempts (lane runs, 2026-12-24, audit WJ-08)", () => {
  test("the row says the type, the venue, the attempt from the second on, and the reason", () => {
    expect(projectJob({ id: "9", type: "step", status: "running", venue: "fx-hpc" }).activity).toBe("step · fx-hpc");
    expect(projectJob({ id: "9", type: "step", status: "running", venue: "fx-hpc", attempts: [{}, {}], desired_max_attempts: 3 }).activity).toBe("step · fx-hpc · attempt 2/3");
    expect(projectJob({ id: "9", type: "step", status: "failed", attempts: [{}, {}, {}], terminalReason: "budget_exhausted" }).activity).toBe("step · attempt 3 · budget_exhausted");
    // A first attempt is not news; a job that says nothing has no activity.
    expect(projectJob({ id: "9", type: "step", status: "running", attempts: [{}], desired_max_attempts: 3 }).activity).toBe("step");
    expect(projectJob({ id: "9", status: "running" }).activity).toBeNull();
  });
});

describe("projectAgent", () => {
  test("the recorded background sub-agent keeps its lineage", () => {
    const running = projectAgent(fxRichAgent(false));
    expect(running).toMatchObject({
      id: "agent:fxagent00001",
      parentId: "agent:fxlead000001",
      kind: "agent",
      title: "check the fit residuals",
      state: "running",
      startedAt: T0 + 1540,
      endedAt: null,
    });
    expect(projectAgent(fxRichAgent(true))).toMatchObject({ state: "done", activity: "residuals look gaussian", endedAt: T0 + 1940 });
  });

  test("a named role is the title and the goal the activity", () => {
    const task = projectAgent({ id: "a1", role: "reviewer", goal: "check the\n fit residuals", state: "running" });
    expect(task).toMatchObject({ title: "reviewer", activity: "check the fit residuals" });
  });

  test("a failed agent says why", () => {
    const task = projectAgent({ id: "a1", role: "reviewer", goal: "g", state: "failed", errorMessage: "model timeout" });
    expect(task).toMatchObject({ state: "failed", activity: "model timeout" });
  });

  test("agents are keyed by the session that started them", () => {
    const rows = [fxRichAgent(false), { id: "a2", state: "running", parentSessionId: "other" }, { id: "a3", state: "idle" }];
    const bySession = agentsBySession(rows, "here");
    expect([...bySession.keys()]).toEqual([FX_SID, "other", "here"]);
    expect(bySession.get("here")?.map((agent) => agent.id)).toEqual(["a3"]);
  });
});

describe("projectLoop and projectJob", () => {
  const loop = { loop_id: "L1", status: "running", phase: "experiment", current_iteration: 4, max_iterations: 10, research_goal: "tune the\nlearning rate" };

  test("a loop carries its iteration count and phase", () => {
    expect(projectLoop(loop)).toEqual([
      { id: "loop:L1", kind: "loop", title: "tune the learning rate", activity: "experiment", state: "running", steerable: false, progress: { n: 4, m: 10 }, endedAt: null },
    ]);
  });

  test("the loop status gives the start and, once it ended, the end", () => {
    const times = { started_at: "2026-11-24T00:00:00Z", completed_at: "2026-11-24T00:10:00Z" };
    expect(projectLoop({ ...loop, ...times })[0]).toMatchObject({ startedAt: T0, endedAt: null });
    expect(projectLoop({ ...loop, ...times, status: "completed" })[0]).toMatchObject({ startedAt: T0, endedAt: T0 + 10 * MIN });
    expect(projectLoop({ ...loop, status: "completed", started_at: "", completed_at: "" })[0]).toMatchObject({ endedAt: null });
  });

  test("the iterations of an ended loop ended with it", () => {
    const recent = [{ iteration_number: 1, status: "completed" }, { iteration_number: 2, status: "evaluating" }];
    const states = (status: string) => projectLoop({ ...loop, status, recent_iterations: recent }).map((task) => task.state);
    expect(states("running")).toEqual(["running", "done", "running"]);
    expect(states("completed")).toEqual(["done", "done", "done"]);
    expect(states("stopped")).toEqual(["stopped", "done", "stopped"]);
  });

  test("an unknown loop status is live, as `loopIsLive` treats it", () => {
    expect(projectLoop({ ...loop, status: "reflecting" })[0]?.state).toBe("running");
  });

  test("iterations are children, oldest first, whatever order the detail lists", () => {
    const recent = [
      { iteration_number: 4, phase: "experiment", status: "running", hypothesis: "lr 3e-4 is too high" },
      { iteration_number: 3, phase: "done", status: "completed" },
      { phase: "no number" },
    ];
    const tasks = projectLoop({ ...loop, recent_iterations: recent }).slice(1);
    expect(tasks.map((task) => `${task.id} ${task.state} ${task.activity}`)).toEqual([
      "iteration:L1:3 done done",
      "iteration:L1:4 running experiment · lr 3e-4 is too high",
    ]);
    expect(tasks.every((task) => task.parentId === "loop:L1" && task.kind === "iteration")).toBe(true);
  });

  test("a paused loop sleeps without an invented wake time", () => {
    const [head] = projectLoop({ ...loop, status: "paused" });
    expect(head?.state).toBe("sleeping");
    expect(head).not.toHaveProperty("wakeAt");
  });

  test("every job status maps; the job id is external", () => {
    const states = ["planned", "queued", "running", "completed", "failed", "cancelled"].map((status) => projectJob({ id: "9", status }).state);
    expect(states).toEqual(["queued", "queued", "running", "done", "failed", "stopped"]);
    const job = projectJob({ id: "468124", type: "slurm", status: "failed", terminalReason: "budget_exhausted", createdAt: "2026-11-24T00:00:00Z", updatedAt: "2026-11-24T00:02:10Z" }, "role:x");
    expect(job).toMatchObject({ id: "job:468124", parentId: "role:x", title: "468124", activity: "slurm · budget_exhausted", external: { jobId: "468124" }, startedAt: T0, endedAt: T0 + 130_000 });
  });

  test("a status no table knows is still live, as the stores treat it", () => {
    expect(projectJob({ id: "1", status: "Finalizing" }).state).toBe("running");
    expect(projectJob({ id: "1", status: "__proto__" }).state).toBe("running");
    expect(projectJob({ id: "1", status: "running", createdAt: "not a date" }).startedAt).toBeUndefined();
  });
});

describe("projectTasks", () => {
  const sources = {
    teams: [{ session_id: "t", name: "team", status: "running", iteration: 1, agents: { a: { role: "a", status: "thinking" } } }],
    workflows: [{ execution_id: "w", status: "running", steps: [{ name: "s", status: "running" }] }],
    loops: [{ loop_id: "l", status: "running", current_iteration: 1, max_iterations: 2, research_goal: "g", recent_iterations: [{ iteration_number: 1 }] }],
    agents: [{ id: "a", state: "running" }],
    jobs: [{ id: "j", status: "running" }],
  };

  test("every plan kind is produced, parents before children, ids from the server's ids", () => {
    const tasks = projectTasks(sources);
    expect(new Set(tasks.map((task) => task.kind))).toEqual(new Set(TASK_KINDS));
    expect(tasks.map((task) => task.id)).toEqual([
      taskIds.teamup("t"),
      taskIds.role("t", "a"),
      taskIds.workflow("w"),
      taskIds.step("w", "s"),
      taskIds.loop("l"),
      taskIds.iteration("l", 1),
      taskIds.agent("a"),
      taskIds.job("j"),
    ]);
    for (const task of tasks) expect(tasks.findIndex((other) => other.id === task.parentId)).toBeLessThan(tasks.indexOf(task));
  });

  test("the payloads survive JSON and fold through the reducer unchanged", () => {
    const tasks = projectTasks(sources);
    expect(JSON.parse(JSON.stringify(tasks))).toEqual(tasks);
    const state = fold(new Log("s1").tasks(tasks));
    const rows = tasksOf(viewOf(state, "s1"));
    expect(rows.map((row) => `${row.id} ${row.kind} ${row.state}`)).toEqual(tasks.map((task) => `${task.id} ${task.kind} ${task.state}`));
    expect(rows.every((row) => !("activity" in row) || typeof row.activity === "string")).toBe(true);
  });

  test("taskUpsertOps counts seq up from the session's last one", () => {
    const base = new Log("s1");
    const ops = taskUpsertOps("s1", projectTasks(sources), 1, T0);
    expect(ops.map((op) => op.seq)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    const view = viewOf(applyOps(applyOps(emptyViewState(), base.ops), ops), "s1");
    expect(view.stale).toBe(false);
    expect(tasksOf(view)).toHaveLength(8);
  });
});

describe("changedUpserts", () => {
  test("a poll that returns the same rows emits nothing", () => {
    const polls = fxWorkPolls();
    const view = viewOf(fold(fxWorkLog()), FX_SID);
    expect(changedUpserts(view, last(polls).tasks)).toEqual([]);
    const team = polls.findLast((poll) => poll.tasks[0]?.kind === "teamup");
    expect(team?.tasks).toHaveLength(5);
    expect(changedUpserts(view, team?.tasks ?? [])).toEqual([]);
  });

  test("only the rows that moved are emitted", () => {
    const workflow = fxWorkPolls().filter((poll) => poll.tasks[0]?.kind === "workflow");
    const view = viewOf(fold(fxWorkLog(workflow.slice(0, 1))), FX_SID);
    const changed = changedUpserts(view, workflow[1]?.tasks ?? []);
    expect(changed.map((task) => task.id)).toEqual(["workflow:fxwf-run-0004", "step:fxwf-run-0004:pick", "step:fxwf-run-0004:fit"]);
  });

  test("without a view everything is new", () => {
    expect(changedUpserts(undefined, [{ id: "job:1" }])).toEqual([{ id: "job:1" }]);
  });
});

describe("restart", () => {
  const NOW = T0 + 20 * MIN;

  /** What the stores hold after their first fetch on launch: the last poll
   * of each server-owned row, and nothing of the history. */
  function firstFetch(polls: readonly Poll[]): Poll[] {
    const newest = new Map<string, Poll>();
    for (const poll of polls) newest.set(poll.tasks[0]?.id ?? "", poll);
    return [...newest.values()];
  }

  test("the tree rebuilt from one fetch equals the tree built live", () => {
    const polls = fxWorkPolls();
    const live = fold(fxWorkLog(polls));
    const rebuilt = fold(fxWorkLog(firstFetch(polls)));
    expect(firstFetch(polls)).toHaveLength(2);
    expect(tasksOf(viewOf(rebuilt, FX_SID))).toEqual(tasksOf(viewOf(live, FX_SID)));
    const tree = (state: typeof live) => outline(taskTree(viewOf(state, FX_SID), { now: NOW }));
    expect(tree(rebuilt)).toEqual(tree(live));
    expect(renderTaskLines(rebuilt, 80, { now: NOW })).toEqual(renderTaskLines(live, 80, { now: NOW }));
  });

  test("a field the last row no longer has is cleared, not kept from an earlier poll", () => {
    const run = tasksOf(viewOf(fold(fxWorkLog()), FX_SID)).find((task) => task.id === "workflow:fxwf-run-0004");
    expect(run).toMatchObject({ state: "done", progress: { n: 4, m: 4 } });
    expect(run).not.toHaveProperty("activity");
  });

  test("a retried run loses its old end time", () => {
    const failed = projectWorkflow({ execution_id: "x", status: "failed", started_at: 100, finished_at: 200 });
    const again = projectWorkflow({ execution_id: "x", status: "running", started_at: 300, finished_at: null });
    const [task] = tasksOf(viewOf(fold(new Log("s1").tasks(failed).tasks(again)), "s1"));
    expect(task).toMatchObject({ state: "running", startedAt: 300_000 });
    expect(task).not.toHaveProperty("endedAt");
  });
});

describe("projectWorkflow: the store's rule for what is live", () => {
  const run = (status: string, extra: Record<string, unknown> = {}) => projectWorkflow({ execution_id: "x", status, ...extra });

  test("the seven live words of the store are live", () => {
    const words = ["queued", "submitted", "pending", "planned", "provisioning", "running", "waiting_approval", "RUNNING"];
    expect(words.map((word) => run(word)[0]?.state)).toEqual(["queued", "running", "queued", "queued", "running", "running", "waiting", "running"]);
  });

  test("a word the store does not know is an ended run that says the word", () => {
    for (const word of ["timeout", "partial", "rejected", "aborted", "expired", "paused", "in_progress"]) {
      expect(run(word)[0]).toMatchObject({ state: "stopped", activity: word });
    }
    expect(run("")[0]).toMatchObject({ state: "stopped", activity: null });
    expect(run("completed")[0]).toMatchObject({ state: "done", activity: null });
    expect(run("cancelled")[0]).toMatchObject({ state: "stopped", activity: null });
  });

  test("a run the server no longer knows is not running", () => {
    const [head, step] = run("running", { _stale: true, steps: [{ name: "fit", status: "running" }] });
    expect(head).toMatchObject({ state: "stopped", activity: "gone from the server, last seen running" });
    expect(step?.state).toBe("stopped");
    expect(run("completed", { _stale: true })[0]?.state).toBe("done");
  });

  test("neither counts as running work", () => {
    const stale = run("running", { _stale: true, steps: [{ name: "fit", status: "running" }] });
    const odd = projectWorkflow({ execution_id: "y", status: "timeout", steps: [{ name: "fit", status: "pending" }] });
    const state = fold(new Log("s1").tasks([...stale, ...odd]));
    expect(headerAttention(state, "s1")).toBe("idle");
    expect(headerAttention(fold(new Log("s1").tasks(run("provisioning"))), "s1")).toBe("1 running");
  });
});

/** T0 as the wire has it: epoch seconds. */
const S0 = T0 / 1000;

/** Rows without their column padding. */
function words(rows: readonly string[]): string[] {
  return rows.map((row) => row.trim().replace(/\s+/g, " "));
}

describe("projectWorkflow: step times and errors", () => {
  const steps = [
    { name: "fetch", status: "succeeded", started_at: S0, finished_at: S0 + 12 },
    { name: "train", status: "failed", started_at: S0 + 12, finished_at: S0 + 60, error: "OOM on\n node m3" },
    { name: "report", status: "running", started_at: S0 + 60, finished_at: S0 + 70, error: "ignored" },
  ];

  test("a step carries its start, its end once it ended, and its error when it failed", () => {
    const [, fetch, train, report] = projectWorkflow({ execution_id: "x", status: "running", steps });
    expect(fetch).toMatchObject({ state: "done", startedAt: T0, endedAt: T0 + 12 * SEC, activity: null });
    expect(train).toMatchObject({ state: "failed", startedAt: T0 + 12 * SEC, endedAt: T0 + 60 * SEC, activity: "OOM on node m3" });
    expect(report).toMatchObject({ state: "running", startedAt: T0 + 60 * SEC, endedAt: null, activity: null });
  });

  test("a step without times has none", () => {
    const [, step] = projectWorkflow({ execution_id: "x", status: "completed", steps: [{ name: "a", status: "succeeded" }] });
    expect(step).toMatchObject({ endedAt: null });
    expect(step).not.toHaveProperty("startedAt");
  });
});

describe("the 60 s fold of projected rows", () => {
  const options = (now: number) => ({ now, focusSid: "s1" });

  test("a finished run folds, with step times or without", () => {
    const timed = [{ name: "a", status: "succeeded", started_at: S0, finished_at: S0 + 30 }, { name: "b", status: "succeeded", started_at: S0 + 30, finished_at: S0 + 60 }];
    const bare = [{ name: "a", status: "succeeded" }, { name: "b", status: "skipped" }];
    for (const steps of [timed, bare]) {
      const log = new Log("s1").tasks(projectWorkflow({ execution_id: "x", workflow_name: "fit", status: "completed", started_at: S0, finished_at: S0 + 60, steps }));
      expect(renderTaskLines(fold(log), 80, options(T0 + 119 * SEC))).toHaveLength(4);
      const progress = steps === timed ? "2/2" : "1/2";
      expect(words(renderTaskLines(fold(log), 80, options(T0 + 120 * MIN)))).toEqual(["DONE (1)", `\u25b6 wf fit \u2713 ${progress} (+2) this session 1m00s`]);
    }
  });

  test("a finished loop folds over its iterations", () => {
    const recent = [1, 2, 3, 4, 5, 6].map((n) => ({ iteration_number: n, status: "completed" }));
    const row = { loop_id: "L", status: "completed", current_iteration: 6, max_iterations: 6, research_goal: "tune", started_at: "2026-11-24T00:00:00Z", completed_at: "2026-11-24T00:30:00Z", recent_iterations: recent };
    const log = new Log("s1").tasks(projectLoop(row));
    expect(renderTaskLines(fold(log), 80, options(T0 + 30 * MIN + 59 * SEC))).toHaveLength(8);
    expect(words(renderTaskLines(fold(log), 80, options(T0 + 120 * MIN)))).toEqual(["DONE (1)", "\u21bb loop tune \u2713 6/6 (+6) this session 30m"]);
  });
});

describe("times without a zone", () => {
  test("a zone-less date-time is the client's local time; one with a zone is absolute", () => {
    const team = (started_at: string) => projectTeam({ session_id: "t", name: "team", status: "running", iteration: 1, started_at })[0];
    expect(team("2026-11-24T09:00:00.123456")?.startedAt).toBe(new Date(2026, 10, 24, 9, 0, 0, 123).getTime());
    expect(team("2026-11-24T09:00:00+09:00")?.startedAt).toBe(T0);
    expect(team("2026-11-24T00:00:00Z")?.startedAt).toBe(T0);
  });
});

describe("projectTeamRun (team.runs, G8; 2026-12-04)", () => {
  test("a plan run is a teamup Task that carries its run id", () => {
    const task = projectTeamRun({ run_id: "plan-1", kind: "plan", name: "survey", status: "running", phase: "agents" });
    expect(task).toMatchObject({ id: "teamrun:plan-1", kind: "teamup", title: "survey", state: "running", activity: "agents", external: { runId: "plan-1" } });
    expect(taskIds.teamRun("plan-1")).toBe("teamrun:plan-1");
  });

  test("a failed run says why and ends at its last update; a nameless one is titled by its id", () => {
    const task = projectTeamRun({ run_id: "plan-2", status: "failed", error: "agent pg\nfailed", updated_at: "2026-11-24T00:00:00Z" });
    expect(task).toMatchObject({ title: "plan-2", state: "failed", activity: "agent pg failed", endedAt: T0 });
  });

  test("projectTasks lists the plan runs after the jobs", () => {
    const ids = projectTasks({ plans: [{ run_id: "p", status: "running" }] }).map((one) => one.id);
    expect(ids).toEqual(["teamrun:p"]);
  });
});
