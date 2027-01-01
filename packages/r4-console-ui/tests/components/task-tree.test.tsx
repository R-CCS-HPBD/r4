import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { TaskTree } from "../../src/components/TaskTree";
import { type ViewState, emptyViewState, renderTaskLines } from "../../src/core";
import { background } from "../../../r4-console-core/tests/render/fixtures";
import { initialTaskList } from "../../src/model/tasks";
import type { TaskListEffect, TaskListState } from "../../src/types";
import { all, cleanup, click, mount, one, press } from "../dom";
import { Ops, T0, fold } from "../ops";

afterEach(cleanup);

/** The background-work state of mockup 80-D, as the core's fixture folds it. */
function fixtureState(): { state: ViewState; now: number } {
  const { view, ui } = background();
  return { state: { sessions: { [view.session.id]: view }, order: [view.session.id] }, now: ui.now as number };
}

function Harness(props: { state: ViewState; now: number; width: number; onEffect: (e: TaskListEffect) => void; initial?: TaskListState }) {
  const [list, setList] = useState<TaskListState>(props.initial ?? initialTaskList());
  return (
    <TaskTree
      state={props.state}
      width={props.width}
      now={props.now}
      focusSid="s1"
      list={list}
      onList={setList}
      onEffect={props.onEffect}
    />
  );
}

function texts(container: HTMLElement): string[] {
  return all(container, ".r4-task-section, .r4-task-row").map((el) => el.textContent ?? "");
}

describe("TaskTree", () => {
  test("rows read as the core's Tasks list (mockup 80-D)", () => {
    const { state, now } = fixtureState();
    for (const width of [40, 80, 120]) {
      const view = mount(<Harness state={state} now={now} width={width} onEffect={vi.fn()} />);
      expect(texts(view.container)).toEqual(renderTaskLines(state, width, { now, focusSid: "s1", cursor: -1 }));
      view.unmount();
    }
  });

  test("tree roles, levels and the needs-you mark", () => {
    const { state, now } = fixtureState();
    const { container } = mount(<Harness state={state} now={now} width={80} onEffect={vi.fn()} />);
    const tree = one(container, ".r4-tasks");
    expect(tree.getAttribute("role")).toBe("tree");
    expect(tree.getAttribute("aria-label")).toBe("Tasks");
    const rows = all(container, ".r4-task-row");
    expect(rows.every((row) => row.getAttribute("role") === "treeitem")).toBe(true);
    expect(rows[0]?.className).toBe("r4-task-row r4-needs");
    expect(rows[0]?.getAttribute("aria-level")).toBe("1");
    expect(rows.some((row) => row.getAttribute("aria-level") === "2")).toBe(true);
    expect(all(container, ".r4-task-section").every((el) => el.getAttribute("role") === "presentation")).toBe(true);
    expect(one(container, ".r4-tasks-filter").textContent).toBe("type to filter");
  });

  test("keys move the focus; Enter on the Ask row opens it", () => {
    const { state, now } = fixtureState();
    const onEffect = vi.fn();
    const { container } = mount(<Harness state={state} now={now} width={80} onEffect={onEffect} />);
    const tree = one(container, ".r4-tasks");
    expect(press(tree, "ArrowDown")).toBe(true);
    const focused = all(container, ".r4-task-row.r4-focused");
    expect(focused).toHaveLength(1);
    expect(focused[0]?.getAttribute("aria-selected")).toBe("true");
    expect(focused[0]?.textContent).toBe(renderTaskLines(state, 80, { now, focusSid: "s1", cursor: 0 })[1]);
    press(tree, "Enter");
    expect(onEffect.mock.calls).toEqual([[{ kind: "ask", sid: "s1", askId: "a2" }]]);
  });

  test("typing filters; no match says so", () => {
    const { state, now } = fixtureState();
    const { container } = mount(<Harness state={state} now={now} width={80} onEffect={vi.fn()} />);
    const tree = one(container, ".r4-tasks");
    for (const key of ["z", "z", "q"]) press(tree, key);
    expect(one(container, ".r4-tasks-filter-text").textContent).toBe("zzq");
    expect(one(container, ".r4-task-empty").textContent).toBe('no task matches "zzq"');
  });

  test("a filter shows how to clear it: Escape, or the clear button (web-next-rubric-21)", () => {
    const { state, now } = fixtureState();
    const onEffect = vi.fn();
    const { container } = mount(<Harness state={state} now={now} width={80} onEffect={onEffect} />);
    const tree = one(container, ".r4-tasks");
    const all0 = texts(container);
    expect(one(container, ".r4-tasks-filter").textContent).toBe("type to filter");
    expect(all(container, ".r4-tasks-clear")).toHaveLength(0);

    for (const key of ["z", "z"]) press(tree, key);
    expect(texts(container)).toEqual([]);
    expect(one(container, ".r4-tasks-filter-hint").textContent).toBe("Esc clears");
    expect(press(tree, "Escape")).toBe(true);
    expect(one(container, ".r4-tasks-filter").textContent).toBe("type to filter");
    expect(texts(container).length).toBe(all0.length);
    expect(onEffect).not.toHaveBeenCalled();

    press(tree, "z");
    const clear = one(container, "button.r4-tasks-clear");
    expect(clear.getAttribute("aria-label")).toBe("Clear filter");
    // Enter on the button is the button's key: the tree neither takes it
    // nor enters a row with it.
    expect(press(clear, "Enter")).toBe(false);
    click(clear);
    expect(one(container, ".r4-tasks-filter").textContent).toBe("type to filter");
    expect(document.activeElement).toBe(tree);
    expect(onEffect).not.toHaveBeenCalled();

    press(tree, "Escape");
    expect(onEffect.mock.calls).toEqual([[{ kind: "close" }]]);
  });

  test("a click focuses the row and enters a task", () => {
    const state = fold(new Ops("s1").task(0, { id: "wf", kind: "workflow", title: "video", state: "running", startedAt: T0 }));
    const onEffect = vi.fn();
    const { container } = mount(<Harness state={state} now={T0 + 5000} width={80} onEffect={onEffect} />);
    const row = one(container, '[data-key="task:s1:wf"]');
    click(row);
    expect(onEffect.mock.calls).toEqual([[{ kind: "enter", sid: "s1", taskId: "wf" }]]);
    expect(one(container, '[data-key="task:s1:wf"]').className).toContain("r4-focused");
  });

  test("no tasks", () => {
    const { container } = mount(<Harness state={emptyViewState()} now={T0} width={80} onEffect={vi.fn()} />);
    expect(one(container, ".r4-task-empty").textContent).toBe("no tasks");
  });

  test("a cursor past the last row marks the row Enter acts on", () => {
    const state = fold(new Ops("s1").task(0, { id: "wf", kind: "workflow", title: "video", state: "running", startedAt: T0 }));
    const onEffect = vi.fn();
    const initial = { cursor: 5, filter: "" };
    const { container } = mount(<Harness state={state} now={T0 + 5000} width={80} onEffect={onEffect} initial={initial} />);
    expect(all(container, ".r4-task-row.r4-focused").map((el) => el.getAttribute("data-key"))).toEqual(["task:s1:wf"]);
    press(one(container, ".r4-tasks"), "Enter");
    expect(onEffect.mock.calls).toEqual([[{ kind: "enter", sid: "s1", taskId: "wf" }]]);
  });

  test("Enter inside an IME composition does nothing", () => {
    const state = fold(new Ops("s1").task(0, { id: "wf", kind: "workflow", title: "video", state: "running", startedAt: T0 }));
    const onEffect = vi.fn();
    const initial = { cursor: 0, filter: "" };
    const { container } = mount(<Harness state={state} now={T0 + 5000} width={80} onEffect={onEffect} initial={initial} />);
    expect(press(one(container, ".r4-tasks"), "Enter", { composing: true })).toBe(false);
    expect(onEffect).not.toHaveBeenCalled();
  });
});
