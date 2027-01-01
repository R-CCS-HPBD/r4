/** Lane UX-S4 review (2026-11-27): the side controller over a runtime whose
 * view changes under it. Each test failed on the integrated lane (b6a3a6eab). */

import { rowCan } from "../../src/shell2/tasks/list-state";
import { describe, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";

import { type ViewState, sessionView } from "../../../r4-console-core/src/view/index";
import { STEER_NOT_WIRED, type SideRuntime, createSideController } from "../../src/shell2/tasks/controller";
import { initialSide, openSide } from "../../src/shell2/tasks/side";
import { columnKeys, listKeys, sideKeys } from "../../src/shell2/tasks/side-screen";
import { Log, MIN, NOW, TEAM, fold } from "./fixtures";

function teamLog(withRole: boolean): Log {
  const log = new Log("s1").task({ id: TEAM, kind: "teamup", title: "paper-review", state: "running", startedAt: NOW - MIN });
  if (!withRole) return log;
  return log.task({ id: "role:experiment", parentId: TEAM, kind: "role", title: "experiment", state: "running", startedAt: NOW - MIN });
}

function mount(first: ViewState, width = 80) {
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
      width: () => width,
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

describe("footer keys when the Tasks list is empty", () => {
  test("an empty page names only Esc, in the pure keys and the mounted controller", () => {
    expect(listKeys("", false)).toEqual(["esc close"]);
    expect(sideKeys(openSide(initialSide()), "page", false)).toEqual(["esc close"]);
    const app = mount(fold(new Log("s1")));
    app.sides.globalKey("ctrl+t");
    expect(app.sides.ui().keys).toEqual(["esc close"]);
    app.dispose();
  });

  test("the footer names only what the selected row answers to (2026-12-25)", () => {
    expect(listKeys("", true, { open: false, actions: false })).toEqual(["esc close"]);
    expect(columnKeys("", true, { open: false, actions: false })).toEqual(["tab chat", "esc close"]);
    const node = (kind: string, id: string) => ({ section: "running", sid: "s1", node: { task: { kind, id }, children: [] } }) as never;
    expect(rowCan(node("plan", "plan:s1"))).toEqual({ open: false, actions: false });
    expect(rowCan(node("job", "job:7"))).toEqual({ open: true, actions: true });
    expect(rowCan({ section: "needs", sid: "s1", ask: {} } as never)).toEqual({ open: true, actions: false });
  });

  test("an empty filtered page names Esc clear, not row actions", () => {
    expect(listKeys("zzz", false)).toEqual(["esc clear"]);
    const app = mount(fold(teamLog(true)));
    app.sides.globalKey("ctrl+t");
    app.sides.key("z");
    expect(app.sides.ui().keys).toEqual(["esc clear"]);
    app.sides.key("escape");
    expect(app.sides.ui().keys).toEqual(["enter open", ". actions", "esc close"]);
    app.dispose();
  });

  test("an empty drawer names Tab and Esc, in the pure keys and the mounted controller", () => {
    expect(columnKeys("", false)).toEqual(["tab chat", "esc close"]);
    expect(sideKeys(openSide(initialSide()), "drawer", false)).toEqual(["tab chat", "esc close"]);
    const app = mount(fold(new Log("s1")), 120);
    app.sides.globalKey("ctrl+t");
    expect(app.sides.ui().keys).toEqual(["tab chat", "esc close"]);
    app.dispose();
  });

  test("rows restore the row actions; the default nonempty keys stay unchanged", () => {
    expect(listKeys()).toEqual(["enter open", ". actions", "esc close"]);
    expect(columnKeys()).toEqual(["enter open", "tab chat", "esc close"]);
    const app = mount(fold(new Log("s1")));
    app.sides.globalKey("ctrl+t");
    expect(app.sides.ui().keys).toEqual(["esc close"]);
    app.swap(fold(teamLog(true)));
    expect(app.sides.ui().keys).toEqual(["enter open", ". actions", "esc close"]);
    app.dispose();
  });
});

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
