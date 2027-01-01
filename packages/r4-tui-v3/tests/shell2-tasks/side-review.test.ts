/** Lane UX-S4 review (2026-11-27): keys of the side region that crossed a
 * session, and Ctrl+G while the list has the keys. Each test failed on the
 * integrated lane (b6a3a6eab). */

import { describe, expect, test } from "bun:test";

import { sectionRows, taskSections } from "../../../r4-console-core/src/tasks/index";
import type { ViewState } from "../../../r4-console-core/src/view/index";
import { rowKey } from "../../src/shell2/tasks/row-key";
import { type SideState, OTHER_SESSION, initialSide, openSide, sideKey } from "../../src/shell2/tasks/side";
import { NOW, fold, mouse, paperReview } from "./fixtures";

/** `s1` as in the scenario; `s2` has an approval of its own. */
function twoAsks(): ViewState {
  return fold(paperReview(), mouse().ask("approval:9", NOW - 30_000));
}

function rowsOf(state: ViewState) {
  return sectionRows(taskSections(state, { now: NOW, focusSid: "s1" }));
}

/** The list open with its cursor on the row whose key is `key`. */
function at(state: ViewState, pick: (key: string) => boolean): SideState {
  const key = rowsOf(state).map(rowKey).find(pick);
  if (key === undefined) throw new Error("no such row");
  const side = openSide(initialSide());
  return { ...side, list: { ...side.list, cursor: key } };
}

function keyIn(state: ViewState, side: SideState, chord: string) {
  return sideKey(side, chord, { state, sid: "s1", rows: rowsOf(state), page: 5 });
}

describe("side keys stay in the session on screen", () => {
  test("a digit on another session's Ask is refused, not answered on this session's bridge", () => {
    const state = twoAsks();
    const result = keyIn(state, at(state, (key) => key === "ask:s2:approval:9"), "1");
    expect(result.action).toEqual({ kind: "toast", text: OTHER_SESSION });
  });

  test("the logs verb on another session's Task is refused, not entered in this session", () => {
    const state = twoAsks();
    const menu = keyIn(state, at(state, (key) => key === "task:s2:workflow:video-ai"), ".").side;
    const logs = menu.menu?.items.find((item) => item.id === "logs");
    expect(logs).toBeDefined();
    const result = keyIn(state, menu, logs!.key);
    expect(result.side.menu).toBeNull();
    expect(result.side.path.taskIds).toEqual([]);
    expect(result.action).toEqual({ kind: "toast", text: OTHER_SESSION });
  });

  // 2026-12-24 (audit D1): `logs` on a role entered its Thread, which has no
  // turns. It runs the view command; the mount opens the role's viewer.
  test("the logs verb on a role of this session runs its view, and enters no Thread", () => {
    const state = twoAsks();
    const menu = keyIn(state, at(state, (key) => key === "task:s1:role:experiment"), ".").side;
    const logs = menu.menu?.items.find((item) => item.id === "logs");
    expect(logs).toBeDefined();
    const result = keyIn(state, menu, logs!.key);
    expect(result.side.path.taskIds).toEqual([]);
    expect(result.action).toEqual({ kind: "run", command: { kind: "view", view: "logs", taskId: "role:experiment" } });
  });
});

describe("Ctrl+G while the list has the keys", () => {
  test("closes the list and opens the oldest Ask's card (plan 2.7: a global key)", () => {
    const state = fold(paperReview());
    const result = keyIn(state, openSide(initialSide()), "ctrl+g");
    expect(result.side.open).toBe(false);
    expect(result.side.answering).toBe("a1");
  });

  test("no open Ask: a toast, and the list keeps the keys", () => {
    const state = fold(mouse());
    const open = openSide(initialSide());
    const result = sideKey(open, "ctrl+g", { state, sid: "s2", rows: [], page: 5 });
    expect(result.side).toBe(open);
    expect(result.action).toEqual({ kind: "toast", text: "nothing is waiting for you" });
  });

  test("with the verb menu open, the menu closes too", () => {
    const state = fold(paperReview());
    const menu = keyIn(state, at(state, (key) => key === "task:s1:job:468124"), ".").side;
    expect(menu.menu).not.toBeNull();
    const result = keyIn(state, menu, "ctrl+g");
    expect(result.side.menu).toBeNull();
    expect(result.side.menuTask).toBeNull();
    expect(result.side.answering).toBe("a1");
  });
});
