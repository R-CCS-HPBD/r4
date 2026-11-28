/** Lane UX-S4 review (2026-11-27): the side controller over a runtime whose
 * view changes under it. Each test failed on the integrated lane (b6a3a6eab). */

import { describe, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";

import { type ViewState, sessionView } from "../../../r4-console-core/src/view/index";
import { STEER_NOT_WIRED, type SideRuntime, createSideController } from "../../src/shell2/tasks/controller";
import { Log, MIN, NOW, TEAM, fold } from "./fixtures";

function teamLog(withRole: boolean): Log {
  const log = new Log("s1").task({ id: TEAM, kind: "teamup", title: "paper-review", state: "running", startedAt: NOW - MIN });
  if (!withRole) return log;
  return log.task({ id: "role:experiment", parentId: TEAM, kind: "role", title: "experiment", state: "running", startedAt: NOW - MIN });
}

function mount(first: ViewState) {
  return createRoot((dispose) => {
    const [state, setState] = createSignal(first);
    const [version, setVersion] = createSignal(0);
    const runtime: SideRuntime = {
      sessionId: "s1",
      view: () => sessionView(state(), "s1")!,
      viewState: () => state(),
      request: () => Promise.resolve(null),
      answerApproval: () => undefined,
      answerQuestion: () => undefined,
      inspectAgent: () => false,
    };
    const toasts: string[] = [];
    const sides = createSideController({
      runtime,
      toast: (text) => toasts.push(text),
      copy: () => undefined,
      width: () => 80,
      height: () => 24,
      now: () => NOW,
      spinnerFrame: () => 0,
      version,
    });
    const swap = (next: ViewState): void => {
      setState(next);
      setVersion((n) => n + 1);
    };
    return { sides, swap, toasts, dispose };
  });
}

describe("the child Thread after the view changed", () => {
  test("one Esc goes up one level of what is on screen, after a rebuild cut the path", () => {
    const app = mount(fold(teamLog(true)));
    app.sides.globalKey("ctrl+t");
    app.sides.key("down");
    app.sides.key("enter");
    expect(app.sides.taskId()).toBe("role:experiment");
    app.swap(fold(teamLog(false)));
    expect(app.sides.taskId()).toBe(TEAM);
    expect(app.sides.escape()).toBe(true);
    expect(app.sides.taskId()).toBeUndefined();
    app.dispose();
  });

  test("a Task that comes back does not reopen a Thread the user left", () => {
    const app = mount(fold(teamLog(true)));
    app.sides.globalKey("ctrl+t");
    app.sides.key("down");
    app.sides.key("enter");
    app.swap(fold(new Log("s1")));
    expect(app.sides.taskId()).toBeUndefined();
    expect(app.sides.escape()).toBe(false);
    app.swap(fold(teamLog(true)));
    expect(app.sides.taskId()).toBeUndefined();
    app.dispose();
  });
});

describe("a steerable child", () => {
  test("the composer is read-only: nothing typed there may reach the parent session's turn", () => {
    const log = new Log("s1").task({ id: "agent:v1", kind: "agent", title: "venue", state: "running", steerable: true, startedAt: NOW - MIN });
    const app = mount(fold(log));
    app.sides.globalKey("ctrl+t");
    app.sides.key("enter");
    expect(app.sides.taskId()).toBe("agent:v1");
    expect(app.sides.readOnly()).toBe(STEER_NOT_WIRED);
    app.dispose();
  });
});
