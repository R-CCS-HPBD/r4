/** Lane UX-S4, task s4-03: the keys of the Tasks list. */

import { describe, expect, test } from "bun:test";

import { type TaskRowRef, gateActivity } from "../../../r4-console-core/src/tasks/index";
import { detailLines } from "../../src/shell2/tasks/detail";
import { rowKey } from "../../src/shell2/tasks/row-key";
import { NO_VERBS, PLAN_NOT_ENTERED, cursorIndex, initialList, listKey } from "../../src/shell2/tasks/list-state";
import { FILTER_MAX, type ListContext, type TasksListState } from "../../src/shell2/tasks/types";
import { Log, NOW, OLD_RUN, TEAM, fold, rowsOf, runsState, scenario } from "./fixtures";

const ROWS = rowsOf(scenario());
const CTX: ListContext = { rows: ROWS, page: 4 };
const KEYS = {
  ask: "ask:s1:a1",
  team: `task:s1:${TEAM}`,
  experiment: "task:s1:role:experiment",
  job: "task:s1:job:468124",
  writer: "task:s1:role:writer",
  loop: "task:s1:loop:tune-lr",
  wf: "task:s2:workflow:video-ai",
  plan: "task:s1:plan:s1",
  literature: "task:s1:role:literature",
};

function at(cursor: string | null, extra: Partial<TasksListState> = {}): TasksListState {
  return { ...initialList(), cursor, ...extra };
}

function press(list: TasksListState, chords: readonly string[], ctx: ListContext = CTX): TasksListState {
  return chords.reduce((state, chord) => listKey(state, chord, ctx).list, list);
}

describe("initialList and cursorIndex", () => {
  test("a new list has no cursor, no filter, no folds", () => {
    expect(initialList()).toEqual({ cursor: null, filter: "", folds: {} });
  });

  test("no cursor yet means the first row", () => {
    expect(cursorIndex(initialList(), ROWS)).toBe(0);
  });

  test("the cursor is found by key", () => {
    expect(cursorIndex(at(KEYS.job), ROWS)).toBe(3);
    expect(cursorIndex(at(KEYS.literature), ROWS)).toBe(8);
  });

  test("a row that went away means the first row; no rows mean none", () => {
    expect(cursorIndex(at("task:s1:gone"), ROWS)).toBe(0);
    expect(cursorIndex(at(KEYS.job), [])).toBe(-1);
    expect(cursorIndex(initialList(), [])).toBe(-1);
  });
});

describe("moving", () => {
  test("down and up move one row and hold on to it by key", () => {
    expect(listKey(initialList(), "down", CTX)).toEqual({ list: at(KEYS.team) });
    expect(press(initialList(), ["down", "down", "down"]).cursor).toBe(KEYS.job);
    expect(press(at(KEYS.job), ["up"]).cursor).toBe(KEYS.experiment);
  });

  test("the ends stop the cursor: no wrap", () => {
    expect(press(initialList(), ["up"]).cursor).toBe(KEYS.ask);
    expect(press(at(KEYS.literature), ["down"]).cursor).toBe(KEYS.literature);
  });

  test("page keys move by the page and stop at the ends", () => {
    expect(press(initialList(), ["pagedown"]).cursor).toBe(KEYS.writer);
    expect(press(initialList(), ["pagedown", "pagedown"]).cursor).toBe(KEYS.literature);
    expect(press(initialList(), ["pagedown", "pagedown", "pagedown"]).cursor).toBe(KEYS.literature);
    expect(press(at(KEYS.loop), ["pageup"]).cursor).toBe(KEYS.team);
    expect(press(at(KEYS.team), ["pageup"]).cursor).toBe(KEYS.ask);
  });

  test("a page below one row still moves one row", () => {
    expect(listKey(initialList(), "pagedown", { rows: ROWS, page: 0 }).list.cursor).toBe(KEYS.team);
    expect(listKey(initialList(), "pagedown", { rows: ROWS, page: 2.9 }).list.cursor).toBe(KEYS.experiment);
  });

  test("home and end", () => {
    expect(press(at(KEYS.job), ["end"]).cursor).toBe(KEYS.literature);
    expect(press(at(KEYS.job), ["home"]).cursor).toBe(KEYS.ask);
  });

  test("a cursor on a row that went away moves from the first row", () => {
    expect(press(at("task:s1:gone"), ["down"]).cursor).toBe(KEYS.team);
  });

  test("an empty list ignores every move", () => {
    const list = initialList();
    for (const chord of ["up", "down", "pageup", "pagedown", "home", "end", "enter", ".", "left", "right"]) {
      const result = listKey(list, chord, { rows: [], page: 4 });
      expect(result.list).toBe(list);
      expect(result.effect).toBeUndefined();
    }
  });

  test("moving has no effect for the mount", () => {
    expect(listKey(initialList(), "down", CTX).effect).toBeUndefined();
  });
});

describe("enter", () => {
  test("on a Task: show its Thread", () => {
    const list = at(KEYS.experiment);
    const result = listKey(list, "enter", CTX);
    expect(result.list).toBe(list);
    expect(result.effect).toEqual({ kind: "enter", sid: "s1", taskId: "role:experiment" });
    expect(Object.hasOwn(result.effect as object, "askId")).toBe(false);
  });

  test("on a Task of another session: the effect names that session", () => {
    expect(listKey(at(KEYS.wf), "enter", CTX).effect).toEqual({ kind: "enter", sid: "s2", taskId: "workflow:video-ai" });
  });

  test("on an Ask of a Task: enter the Task, with the Ask", () => {
    expect(listKey(initialList(), "enter", CTX).effect).toEqual({ kind: "enter", sid: "s1", taskId: "role:reviewer", askId: "a1" });
  });

  test("on an Ask the session owns: open its card", () => {
    const rows = rowsOf(fold(new Log("s1").ask("own", NOW - 1000)));
    expect(rows).toHaveLength(1);
    expect(listKey(initialList(), "enter", { rows, page: 4 }).effect).toEqual({ kind: "focusAsk", sid: "s1", askId: "own" });
  });

  test("2026-12-25: on a run parked at a gate: the run opens, its verbs are under the dot, a digit is filter text", () => {
    const run = { id: "workflow:r1", kind: "workflow", title: "fx", state: "waiting", activity: gateActivity("train") };
    const rows = rowsOf(fold(new Log("s1").task(run)));
    expect(rows.map(rowKey)).toEqual(["gate:s1:workflow:r1"]);
    const ctx = { rows, page: 4 };
    expect(listKey(initialList(), "enter", ctx).effect).toEqual({ kind: "enter", sid: "s1", taskId: "workflow:r1" });
    expect(listKey(initialList(), ".", ctx).effect).toEqual({ kind: "menu", sid: "s1", taskId: "workflow:r1" });
    expect(listKey(initialList(), "1", ctx).list.filter).toBe("1");
    expect(detailLines(rows[0], 80).map((line) => line.text)).toEqual([" fx", " waiting for approval at train"]);
  });

  test("on the plan node: a toast, the plan is in the Thread", () => {
    expect(listKey(at(KEYS.plan), "enter", CTX).effect).toEqual({ kind: "toast", text: PLAN_NOT_ENTERED });
  });
});

describe("escape, the menu, digits", () => {
  test("escape clears a filter first, then closes", () => {
    const filtered = at(KEYS.job, { filter: "fit" });
    const cleared = listKey(filtered, "escape", CTX);
    expect(cleared).toEqual({ list: at(KEYS.job) });
    expect(listKey(cleared.list, "escape", CTX)).toEqual({ list: cleared.list, effect: { kind: "close" } });
  });

  test("a dot opens the verb menu of the Task and is never typed", () => {
    const list = at(KEYS.job, { filter: "x" });
    expect(listKey(list, ".", CTX)).toEqual({ list, effect: { kind: "menu", sid: "s1", taskId: "job:468124" } });
    expect(listKey(initialList(), ".", CTX).effect).toEqual({ kind: "menu", sid: "s1", taskId: "role:reviewer" });
  });

  test("a dot on the plan node, or on an Ask the session owns, says so", () => {
    const plan = at(KEYS.plan);
    expect(listKey(plan, ".", CTX)).toEqual({ list: plan, effect: { kind: "toast", text: NO_VERBS } });
    const rows = rowsOf(fold(new Log("s1").ask("own", NOW - 1000)));
    const list = initialList();
    expect(listKey(list, ".", { rows, page: 4 })).toEqual({ list, effect: { kind: "toast", text: NO_VERBS } });
  });

  test("a digit answers the Ask of the selected row", () => {
    const list = initialList();
    expect(listKey(list, "1", CTX)).toEqual({ list, effect: { kind: "answer", sid: "s1", askId: "a1", optionId: "y" } });
    expect(listKey(list, "2", CTX).effect).toEqual({ kind: "answer", sid: "s1", askId: "a1", optionId: "n" });
  });

  test("a digit beyond the options, or on a row that does not ask, is typed", () => {
    expect(listKey(initialList(), "3", CTX)).toEqual({ list: at(null, { filter: "3" }) });
    expect(listKey(at(KEYS.job), "1", CTX)).toEqual({ list: at(KEYS.job, { filter: "1" }) });
    expect(listKey(at(KEYS.job), "0", CTX).list.filter).toBe("0");
  });

  test("a digit answers on the Task's own row too when the node asks", () => {
    const rows: TaskRowRef[] = rowsOf(fold(new Log("s1").task({ id: "agent:x", kind: "agent", title: "x", state: "running" }).task({ id: "agent:y", parentId: "agent:x", kind: "agent", title: "y", state: "waiting" }).ask("q", NOW - 1000, "agent:x")));
    const own = rows.findIndex((ref) => ref.section !== "needs" && ref.node.task.id === "agent:x");
    expect(own).toBeGreaterThan(0);
    const list = at("task:s1:agent:x");
    expect(listKey(list, "2", { rows, page: 4 }).effect).toEqual({ kind: "answer", sid: "s1", askId: "q", optionId: "n" });
  });
});

describe("the filter", () => {
  test("typing appends; the cursor stays", () => {
    const list = press(at(KEYS.job), ["f", "i", "t"]);
    expect(list).toEqual(at(KEYS.job, { filter: "fit" }));
  });

  test("letters keep their case; other printable characters are typed", () => {
    expect(press(initialList(), ["D", "A", "G", "-", "é", "/"]).filter).toBe("DAG-é/");
  });

  test("a blank is typed only into a filter that has text", () => {
    const empty = initialList();
    expect(listKey(empty, "space", CTX).list).toBe(empty);
    expect(press(initialList(), ["a", "space", "b"]).filter).toBe("a b");
  });

  test("backspace removes one character, a whole one", () => {
    expect(press(at(null, { filter: "abé" }), ["backspace"]).filter).toBe("ab");
    expect(press(at(null, { filter: "a😀" }), ["backspace"]).filter).toBe("a");
    const empty = initialList();
    expect(listKey(empty, "backspace", CTX).list).toBe(empty);
  });

  test("ctrl+u clears the filter", () => {
    expect(press(at(KEYS.job, { filter: "abc" }), ["ctrl+u"])).toEqual(at(KEYS.job));
    const empty = initialList();
    expect(listKey(empty, "ctrl+u", CTX).list).toBe(empty);
  });

  test("the filter stops at its cap", () => {
    const full = at(null, { filter: "x".repeat(FILTER_MAX) });
    expect(listKey(full, "y", CTX).list).toBe(full);
    expect(listKey(full, "space", CTX).list).toBe(full);
    expect(listKey(at(null, { filter: "x".repeat(FILTER_MAX - 1) }), "y", CTX).list.filter).toHaveLength(FILTER_MAX);
  });

  test("keys that type nothing are ignored", () => {
    const list = at(KEYS.job, { filter: "a" });
    for (const chord of ["tab", "ctrl+t", "ctrl+g", "f1", "shift+tab", "alt+enter", "delete", "\x7f", "\x01", ""]) {
      expect(listKey(list, chord, CTX)).toEqual({ list });
      expect(listKey(list, chord, CTX).list).toBe(list);
    }
  });
});

describe("left and right", () => {
  test("left folds an open parent and keeps the cursor on it", () => {
    const result = listKey(at(KEYS.team), "left", CTX);
    expect(result).toEqual({ list: at(KEYS.team, { folds: { [KEYS.team]: true } }) });
  });

  test("left on a leaf goes to its parent on screen", () => {
    expect(listKey(at(KEYS.job), "left", CTX)).toEqual({ list: at(KEYS.experiment) });
    expect(listKey(at(KEYS.writer), "left", CTX)).toEqual({ list: at(KEYS.team) });
  });

  test("left on a root leaf, or on a row whose parent is in another section, does nothing", () => {
    const loop = at(KEYS.loop);
    expect(listKey(loop, "left", CTX).list).toBe(loop);
    const literature = at(KEYS.literature);
    expect(listKey(literature, "left", CTX).list).toBe(literature);
  });

  test("left on a parent that is already folded goes to its parent", () => {
    const list = at(KEYS.experiment, { folds: { [KEYS.experiment]: true } });
    expect(listKey(list, "left", CTX).list).toEqual({ ...list, cursor: KEYS.team });
  });

  test("left and right do nothing on a row under Needs you", () => {
    const list = initialList();
    expect(listKey(list, "left", CTX).list).toBe(list);
    expect(listKey(list, "right", CTX).list).toBe(list);
  });

  test("right opens what the user folded", () => {
    const list = at(KEYS.team, { folds: { [KEYS.team]: true } });
    expect(listKey(list, "right", CTX).list).toEqual(at(KEYS.team, { folds: { [KEYS.team]: false } }));
  });

  test("right opens what the core folded; left folds it again", () => {
    const rows = rowsOf(runsState());
    const ctx: ListContext = { rows, page: 4 };
    const key = `task:s1:${OLD_RUN}`;
    const open = listKey(at(key), "right", ctx).list;
    expect(open.folds).toEqual({ [key]: false });
    expect(listKey(open, "left", ctx).list.folds).toEqual({ [key]: true });
  });

  test("right on an open parent or on a leaf does nothing", () => {
    const team = at(KEYS.team);
    expect(listKey(team, "right", CTX).list).toBe(team);
    const job = at(KEYS.job);
    expect(listKey(job, "right", CTX).list).toBe(job);
  });

  test("folds are replaced, never changed in place", () => {
    const folds = { [KEYS.experiment]: true };
    const list = at(KEYS.team, { folds });
    const next = listKey(list, "left", CTX).list;
    expect(folds).toEqual({ [KEYS.experiment]: true });
    expect(next.folds).toEqual({ [KEYS.experiment]: true, [KEYS.team]: true });
  });
});
