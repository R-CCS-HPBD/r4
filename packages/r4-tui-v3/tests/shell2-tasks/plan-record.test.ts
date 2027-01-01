/**
 * The plan of record in the runtime and the poll (2026-12-24, next-shell
 * parity wave, lane teams; audit TODO-2, D3). Before: nothing in the next
 * shell asked `get_session_plan`, so the plan the agent keeps was nowhere.
 */

import { describe, expect, test } from "bun:test";

import type { TaskSources } from "../../../r4-console-core/src/tasks/index";
import { tasksOf } from "../../../r4-console-core/src/view/index";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { PLAN_NOT_ENTERED, PLAN_RECORD_HINT } from "../../src/shell2/tasks/list-state";
import { foldReply, pollOps } from "../../src/shell2/tasks/poll";
import { PLAN_RECORD_HINT as SIDE_HINT, isPlanRecord } from "../../src/shell2/tasks/side";
import { FakeBridge, type Rec, initResult, settle } from "../shell2/helpers";

const STEPS = [
  { id: "p1", title: "read the picks", status: "completed", progress: 100 },
  { id: "p2", title: "fit per station", status: "in_progress", progress: 50 },
];

describe("foldReply: get_session_plan", () => {
  const req = { method: "get_session_plan" };

  test("the steps become the record; the same steps again change nothing", () => {
    const sources = foldReply({}, req, { steps: STEPS });
    expect(sources.record).toEqual(STEPS);
    expect(foldReply(sources, req, { steps: STEPS.map((step) => ({ ...step })) })).toBe(sources);
    expect(foldReply(sources, req, { steps: [] }).record).toEqual([]);
  });

  test("a step without an id is left out; a reply without steps is not a plan", () => {
    expect(foldReply({}, req, { steps: [{ title: "no id" }, STEPS[0], "junk"] }).record).toEqual([STEPS[0]]);
    const sources: TaskSources = { record: STEPS };
    expect(foldReply(sources, req, {})).toBe(sources);
  });

  test("the plan's Tasks are the plan node, then its steps; no record, no Task", () => {
    const first = pollOps(undefined, "s1", { record: STEPS }, 0);
    expect(first.map((op) => op.task.id)).toEqual(["plan:s1", "planstep:s1:p1", "planstep:s1:p2"]);
    expect(pollOps(undefined, "s1", {}, 0)).toEqual([]);
  });
});

/** A bridge whose task poll finds nothing; `get_session_plan` answers `plan`. */
class PlanBridge extends FakeBridge {
  plan: Rec[] = STEPS;
  asked = 0;

  override request(method: string, params: Rec = {}): Promise<unknown> {
    const empty: Record<string, unknown> = {
      "teamup.list": { sessions: [], count: 0 },
      "loops.list": { loops: [] },
      "workflow.executions.list": { status: "ok", count: 0, executions: [], next_cursor: null },
      "jobs.durable.list": { jobs: [], total: 0, next_cursor: null },
      "team.runs": { runs: [], count: 0 },
    };
    if (method === "get_session_plan") {
      this.asked += 1;
      return Promise.resolve({ steps: this.plan });
    }
    return Object.hasOwn(empty, method) ? Promise.resolve(empty[method]) : super.request(method, params);
  }
}

async function rig(): Promise<{ bridge: PlanBridge; runtime: SessionRuntime }> {
  const bridge = new PlanBridge();
  bridge.initResult = initResult({ id: "s1" });
  const runtime = new SessionRuntime({ bridge });
  await runtime.start();
  return { bridge, runtime };
}

const ids = (runtime: SessionRuntime): string[] => tasksOf(runtime.view()).map((task) => task.id);

describe("the runtime reads the plan of record", () => {
  test("the first poll after a session loads reads it: the plan and its steps are Tasks", async () => {
    const { bridge, runtime } = await rig();
    expect(bridge.asked).toBe(0);
    await runtime.pollTasks();
    await settle();
    expect(bridge.asked).toBe(1);
    expect(ids(runtime)).toEqual(["plan:s1", "planstep:s1:p1", "planstep:s1:p2"]);
    expect(tasksOf(runtime.view())[0]).toMatchObject({ kind: "plan", state: "running", progress: { n: 1, m: 2 }, activity: "fit per station" });
  });

  test("a poll with no turn in between does not read it again; the end of a turn does", async () => {
    const { bridge, runtime } = await rig();
    await runtime.pollTasks();
    await settle();
    await runtime.pollTasks();
    await settle();
    expect(bridge.asked).toBe(1);
    runtime.submit("go on");
    await settle();
    bridge.plan = [STEPS[0]!, { ...STEPS[1]!, status: "completed", progress: 100 }];
    bridge.requests.find((made) => made.method === "send_message")?.resolve({ response: "done" });
    await settle();
    await runtime.pollTasks();
    await settle();
    expect(bridge.asked).toBe(2);
    expect(tasksOf(runtime.view())[0]).toMatchObject({ state: "done", progress: { n: 2, m: 2 } });
  });

  test("a step the agent took out of the plan is stopped, not left as a ghost", async () => {
    const { bridge, runtime } = await rig();
    await runtime.pollTasks();
    await settle();
    runtime.submit("drop the second step");
    await settle();
    bridge.plan = [STEPS[0]!];
    bridge.requests.find((made) => made.method === "send_message")?.resolve({ response: "dropped" });
    await settle();
    await runtime.pollTasks();
    await settle();
    await runtime.pollTasks();
    const gone = tasksOf(runtime.view()).find((task) => task.id === "planstep:s1:p2");
    expect(gone).toMatchObject({ state: "stopped" });
    expect(gone?.activity).toContain("no longer listed");
    expect(tasksOf(runtime.view())[0]).toMatchObject({ state: "done", progress: { n: 1, m: 1 } });
  });

  test("a Thread note (a team event) is no turn of the session: it does not ask again", async () => {
    const { bridge, runtime } = await rig();
    await runtime.pollTasks();
    await settle();
    bridge.deliver({ team_event: { session_id: "fxteam-1", session_name: "fx-team", kind: "team_started", roles: ["pm"] } });
    await settle();
    await runtime.pollTasks();
    await settle();
    expect(bridge.asked).toBe(1);
  });
});

describe("Enter on the plan of record", () => {
  test("the plan node and its steps are the record; a workflow's step and a team are not", () => {
    expect(isPlanRecord({ kind: "plan", id: "plan:s1" })).toBe(true);
    expect(isPlanRecord({ kind: "step", id: "planstep:s1:p1" })).toBe(true);
    expect(isPlanRecord({ kind: "step", id: "step:run-1:fit" })).toBe(false);
    expect(isPlanRecord({ kind: "teamup", id: "teamup:t1" })).toBe(false);
    expect(SIDE_HINT).toBe(PLAN_RECORD_HINT);
    expect(PLAN_RECORD_HINT).not.toBe(PLAN_NOT_ENTERED);
  });
});
