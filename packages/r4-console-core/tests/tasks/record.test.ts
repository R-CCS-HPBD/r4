/**
 * The plan of record in Tasks (2026-12-24, next-shell parity wave, lane
 * teams; audit TODO-2, D3): `projectRecord` (project.ts), the tree's plan
 * node (tree.ts) and the verbs of a plan step (verbs.ts). Before, no code
 * read `get_session_plan`: the `plan` node of the tree was never fed.
 */

import { describe, expect, test } from "bun:test";
import { PLAN_STEP_PREFIX, planTaskId, projectRecord, taskIds, taskVerbIds } from "../../src/tasks/index";
import type { PlanStepSource } from "../../src/tasks/sources";
import { Log, NOW, outline, paperReview, treeOf } from "./helpers";

const STEPS: PlanStepSource[] = [
  { id: "p1", title: "read the picks", status: "completed", progress: 100, completed_at: "2026-12-24T00:10:00Z" },
  { id: "p2", title: "fit per station", status: "in_progress", progress: 50, child_ids: ["p2a"] },
  { id: "p2a", parent_id: "p2", title: "fit the northern stations", status: "in_progress", progress: 40 },
  { id: "p3", title: "write the summary", status: "pending", progress: 0, depends_on: ["p1", "p2"] },
];

describe("projectRecord", () => {
  const tasks = projectRecord("s1", STEPS);

  test("the plan node counts its leaf steps and names the one under way", () => {
    expect(tasks[0]).toMatchObject({ id: "plan:s1", kind: "plan", title: "plan", state: "running", steerable: false, progress: { n: 1, m: 3 }, activity: "fit the northern stations" });
    expect(taskIds.record("s1")).toBe(planTaskId("s1"));
  });

  test("one step Task per step, under its parent step or the plan, in order", () => {
    expect(tasks.slice(1).map((task) => [task.id, task.parentId, task.state, task.activity])).toEqual([
      ["planstep:s1:p1", "plan:s1", "done", null],
      ["planstep:s1:p2", "plan:s1", "running", "50%"],
      ["planstep:s1:p2a", "planstep:s1:p2", "running", "40%"],
      ["planstep:s1:p3", "plan:s1", "queued", "after fit per station"],
    ]);
    expect(tasks.every((task) => task.id === "plan:s1" || (task.kind === "step" && task.id.startsWith(PLAN_STEP_PREFIX)))).toBe(true);
  });

  test("the plan's state: queued before a step starts, done when all are, failed when one did", () => {
    const state = (statuses: string[]): unknown => projectRecord("s1", statuses.map((status, n) => ({ id: `p${n}`, status })))[0]?.state;
    expect(state(["pending", "pending"])).toBe("queued");
    expect(state(["completed", "pending"])).toBe("queued");
    expect(state(["completed", "blocked"])).toBe("waiting");
    expect(state(["completed", "completed"])).toBe("done");
    expect(state(["completed", "failed"])).toBe("failed");
    expect(state(["completed", "failed", "in_progress"])).toBe("running");
  });

  test("a step has no start time (the plan gives only when it was written), and an end only when it ended", () => {
    const made = projectRecord("s1", [{ id: "a", status: "pending", created_at: "2026-12-24T00:00:00Z" }, { id: "b", status: "completed", created_at: "2026-12-24T00:00:00Z", completed_at: "2026-12-24T00:10:00Z" }]);
    expect(made[1]?.startedAt ?? null).toBeNull();
    expect(made[1]?.endedAt ?? null).toBeNull();
    expect(made[2]?.startedAt ?? null).toBeNull();
    expect(made[2]?.endedAt).toBe(Date.parse("2026-12-24T00:10:00Z"));
  });

  test("no step, or no session: no Task", () => {
    expect(projectRecord("s1", [])).toEqual([]);
    expect(projectRecord("", STEPS)).toEqual([]);
  });

  test("a step whose parent is not in the plan hangs under the plan", () => {
    expect(projectRecord("s1", [{ id: "x", parent_id: "gone", status: "pending" }])[1]?.parentId).toBe("plan:s1");
  });
});

describe("the tree: the plan of record is the plan node", () => {
  test("it comes first, with its steps below it in the order of the plan", () => {
    const log = new Log("s1").task({ id: "teamup:t1", kind: "teamup", title: "fx-team", state: "running" }).tasks(projectRecord("s1", STEPS));
    expect(outline(treeOf(log, NOW))).toEqual(["plan:s1", "  planstep:s1:p1", "  planstep:s1:p2", "    planstep:s1:p2a", "  planstep:s1:p3", "teamup:t1"]);
  });

  test("with a plan gate in the Thread too there is still one plan row, and it keeps the gate's Ask", () => {
    const tree = treeOf(paperReview().tasks(projectRecord("s1", STEPS)), NOW);
    expect(tree.filter((node) => node.task.kind === "plan")).toHaveLength(1);
    expect(tree[0]!.task.id).toBe("plan:s1");
    expect(tree[0]!.children.length).toBe(3);
    const gate = treeOf(paperReview(), NOW)[0]!;
    expect(tree[0]!.asks.map((ask) => ask.id)).toEqual(gate.asks.map((ask) => ask.id));
  });
});

describe("the verbs of a plan step", () => {
  test("a step of the plan of record can only be copied: it has no log, no trace, no job", () => {
    expect(taskVerbIds({ id: "planstep:s1:p2", kind: "step", state: "running", steerable: false })).toEqual(["copy_id"]);
    expect(taskVerbIds({ id: "plan:s1", kind: "plan", state: "running", steerable: false })).toEqual(["copy_id"]);
    // A workflow's step keeps its verbs.
    expect(taskVerbIds({ id: "step:run-1:fit", kind: "step", state: "running", steerable: false })).toContain("logs");
  });
});
