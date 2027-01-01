/** `team_event` lines in the runtime (2026-12-24, next-shell parity wave;
 * audit TEAM-2, TEAM-3, TEAM-4, PRUN-2). Before: the runtime dropped the
 * channel, so a team's row moved only on the 5 s poll, never said which
 * role works, and a start that failed said nothing anywhere. */

import { describe, expect, test } from "bun:test";

import { taskIds } from "../../../r4-console-core/src/tasks/index";
import { tasksOf, turnsOf } from "../../../r4-console-core/src/view/index";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { FakeBridge, type Rec, initResult } from "../shell2/helpers";

const TEAM = { session_id: "fxteam-1", session_name: "fx-team", iteration: 1, max_iterations: 3 };
const RUN = { run_id: "fxplan-1", plan: "fx-plan" };
const LISTED = { session_id: "fxteam-1", name: "fx-team", status: "running", iteration: 1, max_iterations: 3, roles: ["pm", "pg"] };

/** A bridge that answers the task poll from `routes`; any other request waits. */
class TeamBridge extends FakeBridge {
  routes: Record<string, (params: Rec) => unknown> = {
    "teamup.list": () => ({ sessions: [LISTED], count: 1 }),
    "loops.list": () => ({ loops: [] }),
    "workflow.executions.list": () => ({ status: "ok", count: 0, executions: [], next_cursor: null }),
    "jobs.durable.list": () => ({ jobs: [], total: 0, next_cursor: null }),
    "team.runs": () => ({ runs: [], count: 0 }),
    "teamup.status": () => ({
      ...LISTED,
      agents: { pm: { role: "pm", status: "idle", current_task: "plan the fit" }, pg: { role: "pg", status: "idle", current_task: null } },
    }),
  };

  override request(method: string, params: Rec = {}): Promise<unknown> {
    const route = this.routes[method];
    return route ? Promise.resolve(route(params)) : super.request(method, params);
  }

  event(line: Rec): void {
    this.deliver({ team_event: line });
  }
}

async function rig(): Promise<{ bridge: TeamBridge; runtime: SessionRuntime; changes: () => number }> {
  const bridge = new TeamBridge();
  bridge.initResult = initResult();
  let changed = 0;
  const runtime = new SessionRuntime({ bridge, onChange: () => (changed += 1) });
  await runtime.start();
  return { bridge, runtime, changes: () => changed };
}

function task(runtime: SessionRuntime, id: string) {
  return tasksOf(runtime.view()).find((one) => one.id === id);
}

function notes(runtime: SessionRuntime): string[] {
  return turnsOf(runtime.view()).flatMap((turn) => turn.blocks.map((block) => `${block.kind}:${block.summary}`));
}

describe("a team-up's events reach Tasks and the Thread", () => {
  test("a team that just started is a Task and a note, before any poll", async () => {
    const { bridge, runtime } = await rig();
    bridge.event({ ...TEAM, iteration: 0, kind: "team_started", crew: "hpc", roles: ["pm", "pg"], tailor: {} });
    expect(task(runtime, taskIds.teamup("fxteam-1"))).toMatchObject({ kind: "teamup", title: "fx-team", state: "queued" });
    expect(task(runtime, taskIds.role("fxteam-1", "pg"))?.kind).toBe("role");
    expect(notes(runtime)).toEqual(["notice:team fx-team started · crew hpc · roles pm, pg · follow it in Tasks"]);
  });

  test("the row says which role works, the moment the line arrives", async () => {
    const { bridge, runtime } = await rig();
    await runtime.pollTasks();
    bridge.event({ ...TEAM, kind: "agent_status", role: "pg", status: "thinking" });
    bridge.event({ ...TEAM, kind: "agent_activity", role: "pg", activity_kind: "tool_call", name: "file_write", preview: "src/fit.py" });
    expect(task(runtime, taskIds.teamup("fxteam-1"))?.activity).toBe("pg: file_write src/fit.py");
    expect(task(runtime, taskIds.role("fxteam-1", "pg"))).toMatchObject({ state: "running", activity: "file_write src/fit.py" });
  });

  test("the next poll keeps what the events said", async () => {
    const { bridge, runtime } = await rig();
    await runtime.pollTasks();
    bridge.event({ ...TEAM, kind: "agent_message", role: "pm", preview: "Plan: fit per station." });
    await runtime.pollTasks();
    expect(task(runtime, taskIds.role("fxteam-1", "pm"))?.activity).toBe("Plan: fit per station.");
    expect(runtime.taskSources().teams?.[0]?.agents?.pm?.current_task).toBe("plan the fit");
  });

  test("the end of a run is the row's outcome and one Thread note", async () => {
    const { bridge, runtime } = await rig();
    await runtime.pollTasks();
    bridge.event({ ...TEAM, kind: "agent_message", role: "pm", preview: "Plan: fit per station." });
    bridge.event({ ...TEAM, kind: "run_finished", status: "running", continued: true, errors: [] });
    expect(task(runtime, taskIds.teamup("fxteam-1"))?.activity).toBe("iteration 1 done, continues");
    expect(notes(runtime)).toEqual(["notice:team fx-team: iteration 1 done, continues"]);
    expect(runtime.teamEvents("fxteam-1").map((line) => line.kind)).toEqual(["agent_message", "run_finished"]);
  });

  test("a start that failed is an error row in the Thread and no Task (TEAM-3)", async () => {
    const { bridge, runtime, changes } = await rig();
    const before = changes();
    bridge.event({ kind: "team_start_error", goal: "fit the residuals", error_text: "no model is serving" });
    expect(notes(runtime)).toEqual(["error:the team did not start: no model is serving"]);
    expect(tasksOf(runtime.view())).toEqual([]);
    expect(changes()).toBeGreaterThan(before);
  });

  test("the wire still folds after an event injected Tasks", async () => {
    const { bridge, runtime } = await rig();
    bridge.event({ ...TEAM, kind: "agent_status", role: "pg", status: "thinking" });
    bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t9" } } });
    bridge.deliver({ event: { type: "response_chunk", message: "after the event", data: {} } });
    const text = turnsOf(runtime.view()).flatMap((turn) => turn.blocks.map((block) => block.body ?? ""));
    expect(text.join("\n")).toContain("after the event");
  });
});

describe("a plan run's events", () => {
  test("its agents are child Tasks, its results one note; the ring keeps the lines", async () => {
    const { bridge, runtime } = await rig();
    bridge.event({ ...RUN, kind: "plan_started" });
    bridge.event({ ...RUN, kind: "agent_started", agent: "fit#1", model: "fixture-model" });
    bridge.event({ ...RUN, kind: "agent_result", agent: "fit#1", tokens: 1200, preview: "the fit converged" });
    expect(task(runtime, taskIds.teamRun("fxplan-1"))).toMatchObject({ title: "fx-plan", state: "running", progress: { n: 1, m: 1 } });
    expect(task(runtime, taskIds.planAgent("fxplan-1", "fit#1"))).toMatchObject({ kind: "agent", state: "done", activity: "the fit converged" });
    expect(notes(runtime)).toEqual(["notice:plan fx-plan: 1 ok · 1.2k tok"]);
    expect(runtime.planEvents("fxplan-1")).toHaveLength(3);
  });
});
