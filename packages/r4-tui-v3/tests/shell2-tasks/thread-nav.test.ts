/** Lane UX-S4, task s4-05: enter and leave a child Thread; Ctrl+G. */

import { describe, expect, test } from "bun:test";

import { renderLines, rowText } from "../../../r4-console-core/src/render/index";
import { gateActivity } from "../../../r4-console-core/src/tasks/index";
import {
  MAX_PATH,
  NO_OPEN_ASK,
  TASK_GONE,
  canEnter,
  currentTaskId,
  enterTask,
  GATE_WAITS,
  gotoAsk,
  leaveTask,
  readOnlyLabel,
  reconcilePath,
  sessionPath,
} from "../../src/shell2/tasks/thread-nav";
import type { ThreadPath } from "../../src/shell2/tasks/types";
import { Log, NOW, SEC, TEAM, fold, mouse, paperReview, scenario, view } from "./fixtures";

const VIEW = view(scenario());

function path(...taskIds: string[]): ThreadPath {
  return { taskIds };
}

describe("canEnter", () => {
  test("every kind of the contract has a Thread", () => {
    for (const kind of ["agent", "teamup", "role", "loop", "iteration", "workflow", "step", "job"]) {
      expect(canEnter({ kind })).toBe(true);
    }
  });

  test("the plan node and a kind this client does not know have none", () => {
    expect(canEnter({ kind: "plan" })).toBe(false);
    expect(canEnter({ kind: "hologram" })).toBe(false);
    expect(canEnter({ kind: "" })).toBe(false);
    expect(canEnter({ kind: "toString" })).toBe(false);
  });
});

describe("enterTask", () => {
  test("the session's Thread is the empty path", () => {
    expect(sessionPath()).toEqual({ taskIds: [] });
    expect(currentTaskId(sessionPath())).toBeUndefined();
  });

  test("entering a root Task", () => {
    expect(enterTask(sessionPath(), VIEW, TEAM)).toEqual({ path: { taskIds: [TEAM] } });
  });

  test("entering a Task at any depth gives the whole breadcrumb", () => {
    const result = enterTask(sessionPath(), VIEW, "job:468124");
    expect(result).toEqual({ path: { taskIds: [TEAM, "role:experiment", "job:468124"] } });
    expect(Object.hasOwn(result, "toast")).toBe(false);
    expect(currentTaskId(result.path)).toBe("job:468124");
  });

  test("the new path does not depend on the old one", () => {
    const from = path("loop:tune-lr");
    expect(enterTask(from, VIEW, "role:writer").path).toEqual({ taskIds: [TEAM, "role:writer"] });
  });

  test("a Task that is gone: the path stays, a toast says so", () => {
    const from = path(TEAM);
    const result = enterTask(from, VIEW, "role:nobody");
    expect(result.path).toBe(from);
    expect(result.toast).toBe(TASK_GONE);
  });

  test("a Task of a kind nobody knows cannot be entered", () => {
    const odd = view(fold(new Log("s1").task({ id: "x1", kind: "hologram", title: "x", state: "running" })));
    const from = sessionPath();
    const result = enterTask(from, odd, "x1");
    expect(result.path).toBe(from);
    expect(result.toast).toBe("a hologram has no thread to open");
  });

  test("a parent the session does not have is where the path starts", () => {
    const orphan = view(fold(new Log("s1").task({ id: "role:lost", parentId: "teamup:elsewhere", kind: "role", title: "lost", state: "running" })));
    expect(enterTask(sessionPath(), orphan, "role:lost").path).toEqual({ taskIds: ["role:lost"] });
  });

  test("a parent cycle off the wire ends the path where it closes", () => {
    const log = new Log("s1")
      .task({ id: "a", parentId: "b", kind: "agent", title: "a", state: "running" })
      .task({ id: "b", parentId: "a", kind: "agent", title: "b", state: "running" });
    expect(enterTask(sessionPath(), view(fold(log)), "a").path).toEqual({ taskIds: ["b", "a"] });
    const self = new Log("s1").task({ id: "me", parentId: "me", kind: "agent", title: "me", state: "running" });
    expect(enterTask(sessionPath(), view(fold(self)), "me").path).toEqual({ taskIds: ["me"] });
  });

  test("a chain deeper than the cap keeps the ids nearest the Task", () => {
    const log = new Log("s1");
    for (let n = 0; n < 20; n += 1) {
      log.task({ id: `n${n}`, parentId: n === 0 ? undefined : `n${n - 1}`, kind: "agent", title: `n${n}`, state: "running" });
    }
    const ids = enterTask(sessionPath(), view(fold(log)), "n19").path.taskIds;
    expect(ids).toHaveLength(MAX_PATH);
    expect(ids[ids.length - 1]).toBe("n19");
    expect(ids[0]).toBe("n4");
  });
});

describe("leaveTask and reconcilePath", () => {
  test("Esc goes up one level at a time", () => {
    const deep = path(TEAM, "role:experiment", "job:468124");
    const up = leaveTask(deep);
    expect(up).toEqual({ taskIds: [TEAM, "role:experiment"] });
    expect(leaveTask(leaveTask(up))).toEqual({ taskIds: [] });
    expect(deep.taskIds).toEqual([TEAM, "role:experiment", "job:468124"]);
  });

  test("the session's Thread has nothing above it", () => {
    const top = sessionPath();
    expect(leaveTask(top)).toBe(top);
  });

  test("a path whose Tasks are all still listed is left alone", () => {
    const deep = path(TEAM, "role:experiment");
    expect(reconcilePath(deep, VIEW)).toBe(deep);
    const top = sessionPath();
    expect(reconcilePath(top, VIEW)).toBe(top);
  });

  test("after a rebuild the path is cut at the first Task that is gone", () => {
    expect(reconcilePath(path(TEAM, "role:gone", "job:468124"), VIEW)).toEqual({ taskIds: [TEAM] });
    expect(reconcilePath(path("teamup:gone", "role:experiment"), VIEW)).toEqual({ taskIds: [] });
  });
});

describe("readOnlyLabel", () => {
  test("the session's Thread can be typed into", () => {
    expect(readOnlyLabel(VIEW, sessionPath())).toBeNull();
  });

  test("a child says it is read-only, in the core's words", () => {
    const inside = path(TEAM, "role:experiment");
    expect(readOnlyLabel(VIEW, inside)).toBe("read-only child · esc back");
    const composer = renderLines(VIEW, 80, { taskId: "role:experiment", now: NOW }).find((row) => row.region === "composer");
    expect(rowText(composer!).trim()).toBe(readOnlyLabel(VIEW, inside)!);
  });

  test("a step says step", () => {
    const steps = view(fold(new Log("s1").task({ id: "step:r:train", kind: "step", title: "train", state: "running" })));
    expect(readOnlyLabel(steps, path("step:r:train"))).toBe("read-only step · esc back");
  });

  test("a steerable Task is live: no label", () => {
    const steer = view(fold(new Log("s1").task({ id: "agent:s", kind: "agent", title: "s", state: "running", steerable: true })));
    expect(readOnlyLabel(steer, path("agent:s"))).toBeNull();
  });

  test("a Task the view does not have: no label", () => {
    expect(readOnlyLabel(VIEW, path("role:gone"))).toBeNull();
  });
});

describe("gotoAsk (Ctrl+G)", () => {
  test("nothing waits: a toast", () => {
    expect(gotoAsk(fold(mouse()), undefined, "s2")).toEqual({ kind: "none", toast: NO_OPEN_ASK });
  });

  test("2026-12-25: a run parked at a gate is not nothing: the toast says where to answer it", () => {
    const run = { id: "workflow:r1", kind: "workflow", title: "fx", state: "waiting", activity: gateActivity("train") };
    expect(gotoAsk(fold(new Log("s1").task(run)), undefined, "s1")).toEqual({ kind: "none", toast: GATE_WAITS });
  });

  test("the oldest open Ask of the session on screen, with the path to its Task", () => {
    expect(gotoAsk(scenario(), undefined, "s1")).toEqual({ kind: "here", sid: "s1", askId: "a1", path: [TEAM, "role:reviewer"] });
  });

  test("an Ask in another session is named, not opened", () => {
    expect(gotoAsk(scenario(), undefined, "s2")).toEqual({
      kind: "elsewhere",
      sid: "s1",
      askId: "a1",
      path: [TEAM, "role:reviewer"],
      toast: 'a request waits in session "fit residuals"',
    });
  });

  test("a session without a title is named by its id", () => {
    const state = fold(new Log("s7", "").ask("q", NOW - SEC), mouse());
    const result = gotoAsk(state, undefined, "s2");
    expect(result.kind).toBe("elsewhere");
    expect((result as { toast: string }).toast).toBe('a request waits in session "s7"');
  });

  test("pressing again walks the Asks in age order and wraps", () => {
    const state = fold(paperReview().ask("a2", NOW - 5 * SEC), mouse().ask("m1", NOW - 10 * SEC));
    const first = gotoAsk(state, undefined, "s1");
    expect(first).toMatchObject({ kind: "here", askId: "a1" });
    const second = gotoAsk(state, "a1", "s1");
    expect(second).toMatchObject({ kind: "elsewhere", sid: "s2", askId: "m1", path: [] });
    const third = gotoAsk(state, "m1", "s1");
    expect(third).toEqual({ kind: "here", sid: "s1", askId: "a2", path: [] });
    expect(gotoAsk(state, "a2", "s1")).toMatchObject({ kind: "here", askId: "a1" });
  });

  test("an Ask that was answered meanwhile starts from the oldest again", () => {
    const state = fold(paperReview().ask("a2", NOW - 5 * SEC));
    expect(gotoAsk(state, "answered-long-ago", "s1")).toMatchObject({ kind: "here", askId: "a1" });
  });
});
