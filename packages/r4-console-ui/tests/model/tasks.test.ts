import { beforeAll, describe, expect, test } from "vitest";

import { emptyViewState, sectionLines, sectionRows, taskSections } from "../../src/core";
import { clearedFilter, initialTaskList, taskListItems, taskListKey } from "../../src/model/tasks";
import type { KeyPress, TaskListItem, TaskListState } from "../../src/types";
import { Ops, T0, fold } from "../ops";

const k = (key: string, mods: Partial<KeyPress> = {}): KeyPress => ({ key, ...mods });
const NOW = T0 + 200_000;

/** A team-up with four roles, one of which asks; a second session with a
 * running workflow; a finished job long ago. */
function world() {
  const at = (ms: number) => T0 + ms;
  return fold(
    new Ops("s1", { title: "fit residuals" })
      .turn(0, "t1", "/teamup run review")
      .task(0, { id: "team", kind: "teamup", title: "review", state: "running", progress: { n: 1, m: 4 }, startedAt: at(0) })
      .task(0, { id: "lit", parentId: "team", kind: "role", title: "literature", state: "done", activity: "9 tools", startedAt: at(0), endedAt: at(100_000) })
      .task(0, { id: "exp", parentId: "team", kind: "role", title: "experiment", state: "running", activity: "job 77 · array 3/8", startedAt: at(14_000) })
      .task(0, { id: "rev", parentId: "team", kind: "role", title: "reviewer", state: "waiting", activity: "wants to write fit.md", startedAt: at(171_000), askId: "a2" })
      .task(0, { id: "wri", parentId: "team", kind: "role", title: "writer", state: "queued" })
      .ask(171_000, "a2", "write_file results/fit.md", { taskId: "rev" }),
    new Ops("s2", { title: "mouse" }).task(0, { id: "wf", kind: "workflow", title: "video", state: "running", progress: { n: 3, m: 7 }, startedAt: at(0) }),
    new Ops("s3", { title: "old" }).task(0, { id: "job9", kind: "job", title: "9", state: "done", startedAt: at(0), endedAt: at(1000) }),
  );
}

function rowsOf(items: TaskListItem[]) {
  return items.filter((item): item is Extract<TaskListItem, { kind: "row" }> => item.kind === "row");
}

describe("taskListItems", () => {
  for (const width of [40, 80, 120]) {
    test(`texts equal the core's section lines at ${width} columns`, () => {
      const state = world();
      for (const cursor of [-1, 0, 3]) {
        const options = { now: NOW, focusSid: "s1", cursor };
        const items = taskListItems(state, width, options);
        const sections = taskSections(state, { now: NOW, focusSid: "s1" });
        expect(items.map((item) => item.text)).toEqual(sectionLines(sections, width, options));
      }
    });
  }

  test("ascii and a filter reach the core", () => {
    const state = world();
    const options = { now: NOW, focusSid: "s1", ascii: true, filter: "exp" };
    const items = taskListItems(state, 80, options);
    const sections = taskSections(state, { now: NOW, focusSid: "s1", filter: "exp" });
    expect(items.map((item) => item.text)).toEqual(sectionLines(sections, 80, options));
  });

  test("2026-12-25: a run parked at a gate is a needs row with no Ask; Enter enters the run", () => {
    const state = fold(new Ops("s1", { title: "fit" }).task(0, { id: "workflow:r", kind: "workflow", title: "fx", state: "waiting", activity: "waiting for approval at train" }));
    const items = taskListItems(state, 80, { now: NOW, focusSid: "s1" });
    const [row] = rowsOf(items);
    expect([row?.key, row?.needsYou, row !== undefined && "askId" in row]).toEqual(["gate:s1:workflow:r", true, false]);
    const list = { ...initialTaskList(), cursor: 0 };
    expect(taskListKey(list, items, k("Enter")).effect).toEqual({ kind: "enter", sid: "s1", taskId: "workflow:r" });
  });

  test("section items lead their rows", () => {
    const items = taskListItems(world(), 80, { now: NOW, focusSid: "s1" });
    const sections = items.filter((item) => item.kind === "section");
    expect(sections.map((item) => item.key)).toEqual(["section:needs", "section:running", "section:done"]);
    expect(items[0]?.kind).toBe("section");
  });

  test("row items carry their ids, depth, focus and needs-you mark", () => {
    const state = world();
    const items = taskListItems(state, 80, { now: NOW, focusSid: "s1", cursor: 0 });
    const rows = rowsOf(items);
    const refs = sectionRows(taskSections(state, { now: NOW, focusSid: "s1" }));
    expect(rows).toHaveLength(refs.length);
    const ask = rows[0];
    expect(ask?.key).toBe("ask:s1:a2");
    expect(ask?.askId).toBe("a2");
    expect(ask?.taskId).toBe("rev");
    expect(ask?.sid).toBe("s1");
    expect(ask?.needsYou).toBe(true);
    expect(ask?.focused).toBe(true);
    expect(rows.filter((row) => row.focused)).toHaveLength(1);
    const team = rows.find((row) => row.key === "task:s1:team");
    expect(team?.depth).toBe(0);
    expect(team && "askId" in team).toBe(false);
    const exp = rows.find((row) => row.key === "task:s1:exp");
    expect(exp?.depth).toBe(1);
    expect(exp?.needsYou).toBe(false);
    expect(rows.some((row) => row.key === "task:s2:wf")).toBe(true);
    for (const [index, row] of rows.entries()) expect(row.depth).toBe(refs[index]?.depth);
  });

  test("an Ask of the session itself has no task id", () => {
    const state = fold(new Ops("s1").turn(0, "t1").ask(10, "a1", "run it?"));
    const rows = rowsOf(taskListItems(state, 80, { now: T0 + 20 }));
    expect(rows[0]?.key).toBe("ask:s1:a1");
    expect(rows[0] && "taskId" in rows[0]).toBe(false);
  });

  test("nothing at all is an empty list", () => {
    expect(taskListItems(emptyViewState(), 80, { now: NOW })).toEqual([]);
    expect(taskListItems(world(), 80, { now: NOW, filter: "no such thing" })).toEqual([]);
  });
});

describe("taskListKey", () => {
  let items: TaskListItem[] = [];
  let rows: ReturnType<typeof rowsOf> = [];
  let last = -1;
  beforeAll(() => {
    items = taskListItems(world(), 80, { now: NOW, focusSid: "s1" });
    rows = rowsOf(items);
    last = rows.length - 1;
  });
  const at = (cursor: number, filter = ""): TaskListState => ({ cursor, filter });

  test("initial state", () => {
    expect(initialTaskList()).toEqual({ cursor: -1, filter: "" });
  });

  test("moving", () => {
    expect(taskListKey(at(-1), items, k("ArrowDown")).state.cursor).toBe(0);
    expect(taskListKey(at(-1), items, k("ArrowUp")).state.cursor).toBe(0);
    expect(taskListKey(at(1), items, k("ArrowDown")).state.cursor).toBe(2);
    expect(taskListKey(at(last), items, k("ArrowDown")).state.cursor).toBe(last);
    expect(taskListKey(at(0), items, k("ArrowUp")).state.cursor).toBe(0);
    expect(taskListKey(at(3), items, k("Home")).state.cursor).toBe(0);
    expect(taskListKey(at(0), items, k("End")).state.cursor).toBe(last);
    expect(taskListKey(at(99), items, k("ArrowUp")).state.cursor).toBe(last - 1);
    expect(taskListKey(at(1), items, k("ArrowDown")).used).toBe(true);
  });

  test("no rows", () => {
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End"]) {
      const r = taskListKey(at(2), [], k(key));
      expect(r.state.cursor).toBe(-1);
      expect(r.used).toBe(true);
    }
    expect(taskListKey(at(-1), [], k("Enter")).effect).toBeUndefined();
  });

  test("Enter on a needs row opens its Ask; on a task row enters it", () => {
    expect(taskListKey(at(0), items, k("Enter")).effect).toEqual({ kind: "ask", sid: "s1", askId: "a2" });
    const team = rows.findIndex((row) => row.key === "task:s1:team");
    expect(taskListKey(at(team), items, k("Enter")).effect).toEqual({ kind: "enter", sid: "s1", taskId: "team" });
    const r = taskListKey(at(-1), items, k("Enter"));
    expect(r.effect).toBeUndefined();
    expect(r.used).toBe(true);
  });

  test("ArrowRight enters a task row only", () => {
    const team = rows.findIndex((row) => row.key === "task:s1:team");
    expect(taskListKey(at(team), items, k("ArrowRight")).effect).toEqual({ kind: "enter", sid: "s1", taskId: "team" });
    const onAsk = taskListKey(at(0), items, k("ArrowRight"));
    expect(onAsk.effect).toBeUndefined();
    expect(onAsk.used).toBe(true);
  });

  test("ArrowLeft and Escape close", () => {
    expect(taskListKey(at(0), items, k("ArrowLeft")).effect).toEqual({ kind: "close" });
    expect(taskListKey(at(0), items, k("Escape")).effect).toEqual({ kind: "close" });
  });

  test("Escape clears a filter first; only with none does it close (web-next-rubric-21)", () => {
    const cleared = taskListKey(at(2, "rev"), items, k("Escape"));
    expect(cleared).toEqual({ state: { cursor: 0, filter: "" }, used: true });
    const closed = taskListKey(cleared.state, items, k("Escape"));
    expect(closed.effect).toEqual({ kind: "close" });
    expect(closed.state).toBe(cleared.state);
    expect(clearedFilter()).toEqual({ cursor: 0, filter: "" });
    // ArrowLeft leaves the list whatever the filter, and keeps it.
    expect(taskListKey(at(0, "rev"), items, k("ArrowLeft"))).toEqual({ state: at(0, "rev"), used: true, effect: { kind: "close" } });
  });

  test("a digit on an Ask row opens its card and never answers; elsewhere it filters (web-next-rubric-08)", () => {
    expect(taskListKey(at(0), items, k("2")).effect).toEqual({ kind: "ask", sid: "s1", askId: "a2" });
    const team = rows.findIndex((row) => row.key === "task:s1:team");
    const typed = taskListKey(at(team), items, k("2"));
    expect(typed.effect).toBeUndefined();
    expect(typed.state).toEqual({ cursor: 0, filter: "2" });
  });

  test("typing filters and Backspace removes a code point", () => {
    const typed = taskListKey(at(4, "ex"), items, k("p"));
    expect(typed).toEqual({ state: { cursor: 0, filter: "exp" }, used: true });
    expect(taskListKey(at(4, "a😀"), items, k("Backspace")).state).toEqual({ cursor: 0, filter: "a" });
    const empty = taskListKey(at(4, ""), items, k("Backspace"));
    expect(empty.used).toBe(true);
    expect(empty.state.filter).toBe("");
  });

  test("chords and unknown named keys are not used, state kept", () => {
    const state = at(1);
    const chord = taskListKey(state, items, k("t", { ctrl: true }));
    expect(chord).toEqual({ state, used: false });
    expect(chord.state).toBe(state);
    expect(taskListKey(state, items, k("F5"))).toEqual({ state, used: false });
  });

  test("a key named like an Object.prototype member is no move", () => {
    const state = at(1);
    for (const key of ["toString", "constructor", "valueOf"]) {
      expect(taskListKey(state, items, k(key))).toEqual({ state, used: false });
    }
  });
});
