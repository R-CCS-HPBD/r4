/**
 * The Tasks column: its verb menu opens beside the row it acts on, and an
 * empty list that has the keys says so (UX review 2026-12-30, finding
 * tui-next rubric-28).
 */

import { describe, expect, test } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { emptyViewState } from "../../../r4-console-core/src/view/index";
import { openMenu } from "../../src/shell2/menu/model";
import { initialNav } from "../../src/shell2/state/nav";
import { panelLines } from "../../src/shell2/tasks/panel";
import { initialSide, openSide, sideFrame, sideKey } from "../../src/shell2/tasks/side";
import { menuTop, withSideMenu } from "../../src/shell2/tasks/side-menu";
import { shellScreen } from "../../src/shell2/tasks/side-screen";
import { NOW, scenario } from "./fixtures";

const STATE = scenario();
const WIDE = { state: STATE, sid: "s1", width: 140, height: 30, now: NOW };

function withMenu(input: typeof WIDE) {
  const side = openSide(initialSide());
  const ctx = { state: STATE, sid: "s1", rows: sideFrame(side, input).rows, page: 5 };
  const onTask = sideKey(side, "down", ctx).side;
  const opened = sideKey(onTask, ".", { ...ctx, rows: sideFrame(onTask, input).rows }).side;
  return { closed: onTask, opened };
}

describe("the verb menu of a Tasks row in the column (rubric-28)", () => {
  test("it is drawn in the column, under the selected row, not in the dock over the Thread", () => {
    const { closed, opened } = withMenu(WIDE);
    expect(opened.menu).not.toBeNull();
    const before = sideFrame(closed, WIDE).panel.map(rowText);
    const frame = sideFrame(opened, WIDE);
    const panel = frame.panel.map(rowText);
    expect(panel).toHaveLength(before.length);
    const selected = before.findIndex((row) => row.startsWith("│ ▌"));
    expect(selected).toBeGreaterThan(0);
    expect(panel[selected]).toBe(before[selected]);
    expect(panel[selected + 1]).toStartWith("│ . ");
    expect(panel[selected + 2]).toMatch(/^│ ▸ \S+ /u);
    // The Thread's side has no menu row.
    const view = STATE.sessions.s1!;
    const screen = shellScreen({ view, state: STATE, width: 140, height: 30, now: NOW, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [] }, opened, frame);
    expect(screen.dock.map(rowText).join("\n")).not.toContain(" . ");
  });

  test("on a page (under 100 columns) it stays over the prompt row, as before", () => {
    const narrow = { ...WIDE, width: 80 };
    const { opened } = withMenu(narrow);
    const frame = sideFrame(opened, narrow);
    expect(frame.panel.map(rowText).join("\n")).not.toContain(" . ");
    const screen = shellScreen({ view: STATE.sessions.s1!, state: STATE, width: 80, height: 30, now: NOW, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [] }, opened, frame);
    expect(screen.dock.map(rowText)[0]).toStartWith(" . ");
  });

  test("a menu that would run past the foot moves up; it never covers the head rows", () => {
    expect(menuTop({ row: 4, head: 1 }, 3, 20)).toBe(5);
    expect(menuTop({ row: 18, head: 1 }, 5, 20)).toBe(15);
    expect(menuTop({ row: 2, head: 2 }, 30, 20)).toBe(2);
    expect(menuTop({ row: -1, head: 1 }, 3, 20)).toBe(2);
    const panel = Array.from({ length: 6 }, (_, index) => ({ region: "thread" as const, spans: [{ text: `│ row ${index}` }] }));
    const menu = openMenu("fx-run", [{ id: "logs", label: "logs" }, { id: "stop", label: "stop" }])!;
    const rows = withSideMenu(panel, menu, { width: 30, row: 4, head: 1 }).map(rowText);
    expect(rows).toEqual(["│ row 0", "│ row 1", "│ row 2", "│ . fx-run", "│ ▸ l logs", "│   s stop"]);
    for (const row of withSideMenu(panel, menu, { width: 8, row: 1, head: 1 }).map(rowText)) expect(row.length).toBeLessThanOrEqual(8);
  });
});

describe("an empty Tasks list that has the keys (rubric-28)", () => {
  const empty = { ...WIDE, state: emptyViewState(), sid: "s0" };

  test("marks its one line with the focus bar; without the keys it does not", () => {
    const focused = sideFrame(openSide(initialSide()), empty).panel.map(rowText);
    expect(focused).toContain("│ ▌ · no tasks");
    const blurred = sideFrame({ ...openSide(initialSide()), focused: false }, empty).panel.map(rowText);
    expect(blurred).toContain("│ · no tasks");
    expect(blurred.join("\n")).not.toContain("▌");
  });

  test("the ASCII set has its own bar", () => {
    const sections = { needs: [], running: [], done: [], counts: { needs: 0, running: 0, done: 0 } };
    const input = { sections, cursor: -1, filter: "", mode: "drawer" as const, width: 40, height: 5, start: 0, now: NOW };
    expect(panelLines({ ...input, focused: true, ascii: true } as never)[0]?.text).toStartWith(" | ");
    expect(panelLines(input as never)[0]?.text).toBe(" · no tasks");
  });
});
