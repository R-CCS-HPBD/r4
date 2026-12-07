/** Lane UX-S4, task s4-01: where the Tasks region is, and its window. */

import { describe, expect, test } from "bun:test";

import { sidePlacement } from "../../src/shell2/tasks/placement";
import type { TasksSetting } from "../../src/shell2/tasks/types";
import { listLineCount, rowLine, windowSlice, windowStart } from "../../src/shell2/tasks/window";
import { rowsOf, runsState, scenario, sectionsOf } from "./fixtures";

const SETTINGS: readonly TasksSetting[] = ["auto", "docked", "off"];

describe("sidePlacement", () => {
  test("under 100 columns Tasks is a full page, and only when open", () => {
    for (const setting of SETTINGS) {
      expect(sidePlacement(80, setting, true)).toEqual({ mode: "page", sideWidth: 80, threadWidth: 0 });
      expect(sidePlacement(99, setting, true)).toEqual({ mode: "page", sideWidth: 99, threadWidth: 0 });
      expect(sidePlacement(80, setting, false)).toEqual({ mode: "none", sideWidth: 0, threadWidth: 80 });
    }
  });

  test("lane L4 (plan P6): the drawer starts at 100 columns, 38 % of the width up to 40", () => {
    // The table of the plan: 99 / 100 / 119 / 120 / 159 / 160.
    expect(sidePlacement(99, "auto", true).mode).toBe("page");
    expect(sidePlacement(100, "auto", true)).toEqual({ mode: "drawer", sideWidth: 38, threadWidth: 62 });
    expect(sidePlacement(110, "auto", true)).toEqual({ mode: "drawer", sideWidth: 40, threadWidth: 70 });
    expect(sidePlacement(119, "off", true)).toEqual({ mode: "drawer", sideWidth: 40, threadWidth: 79 });
    expect(sidePlacement(105, "auto", false).mode).toBe("none");
    expect(sidePlacement(100, "docked", false)).toEqual({ mode: "drawer", sideWidth: 38, threadWidth: 62 });
    expect(sidePlacement(160, "auto", true)).toEqual({ mode: "dock", sideWidth: 44, threadWidth: 116 });
  });

  test("from 120 to 159 columns it is a drawer of 40", () => {
    expect(sidePlacement(120, "auto", true)).toEqual({ mode: "drawer", sideWidth: 40, threadWidth: 80 });
    expect(sidePlacement(159, "off", true)).toEqual({ mode: "drawer", sideWidth: 40, threadWidth: 119 });
    expect(sidePlacement(120, "auto", false)).toEqual({ mode: "none", sideWidth: 0, threadWidth: 120 });
    expect(sidePlacement(140, "off", false).mode).toBe("none");
  });

  test("a pinned drawer stays open while the user works", () => {
    expect(sidePlacement(130, "docked", false)).toEqual({ mode: "drawer", sideWidth: 40, threadWidth: 90 });
  });

  test("from 160 columns it is docked by default, 44 columns", () => {
    expect(sidePlacement(160, "auto", false)).toEqual({ mode: "dock", sideWidth: 44, threadWidth: 116 });
    expect(sidePlacement(180, "docked", false)).toEqual({ mode: "dock", sideWidth: 44, threadWidth: 136 });
    expect(sidePlacement(200, "auto", true).mode).toBe("dock");
  });

  test("the setting off keeps a wide screen clear until Ctrl+T", () => {
    expect(sidePlacement(180, "off", false)).toEqual({ mode: "none", sideWidth: 0, threadWidth: 180 });
    expect(sidePlacement(180, "off", true)).toEqual({ mode: "dock", sideWidth: 44, threadWidth: 136 });
  });

  test("a width that is no number counts as 0; a fraction is floored", () => {
    expect(sidePlacement(Number.NaN, "auto", false)).toEqual({ mode: "none", sideWidth: 0, threadWidth: 0 });
    expect(sidePlacement(-5, "auto", true)).toEqual({ mode: "page", sideWidth: 0, threadWidth: 0 });
    expect(sidePlacement(Number.POSITIVE_INFINITY, "auto", true).mode).toBe("page");
    expect(sidePlacement(99.9, "auto", true)).toEqual({ mode: "page", sideWidth: 99, threadWidth: 0 });
    expect(sidePlacement(160.7, "auto", false)).toEqual({ mode: "dock", sideWidth: 44, threadWidth: 116 });
  });
});

describe("windowStart", () => {
  test("a list that fits never scrolls", () => {
    expect(windowStart(0, 5, 10, 20)).toBe(0);
    expect(windowStart(7, 5, 10, 20)).toBe(0);
    expect(windowStart(3, -1, 10, 10)).toBe(0);
  });

  test("a cursor inside the window leaves it alone", () => {
    expect(windowStart(10, 10, 200, 20)).toBe(10);
    expect(windowStart(10, 29, 200, 20)).toBe(10);
    expect(windowStart(10, 15, 200, 20)).toBe(10);
  });

  test("a cursor below the window scrolls just enough", () => {
    expect(windowStart(10, 30, 200, 20)).toBe(11);
    expect(windowStart(0, 199, 200, 20)).toBe(180);
  });

  test("a cursor above the window becomes its first line", () => {
    expect(windowStart(10, 9, 200, 20)).toBe(9);
    expect(windowStart(180, 0, 200, 20)).toBe(0);
  });

  test("no cursor keeps the window, cut to the list", () => {
    expect(windowStart(50, -1, 200, 20)).toBe(50);
    expect(windowStart(500, -1, 200, 20)).toBe(180);
    expect(windowStart(-4, -1, 200, 20)).toBe(0);
  });

  test("a list that shrank pulls the window back", () => {
    expect(windowStart(180, 30, 40, 20)).toBe(20);
    expect(windowStart(180, 39, 40, 20)).toBe(20);
  });

  test("odd sizes: no room counts as one line, an empty list starts at 0", () => {
    expect(windowStart(0, 7, 10, 0)).toBe(7);
    expect(windowStart(3, 7, 10, -2)).toBe(7);
    expect(windowStart(4, 2, 0, 5)).toBe(0);
    expect(windowStart(4, 2, -3, 5)).toBe(0);
    expect(windowStart(2.7, 3, 100, 10.9)).toBe(2);
  });

  test("walking 200 lines down and up keeps the cursor on screen", () => {
    let start = 0;
    for (let cursor = 0; cursor < 200; cursor += 1) {
      start = windowStart(start, cursor, 200, 20);
      expect(cursor).toBeGreaterThanOrEqual(start);
      expect(cursor).toBeLessThan(start + 20);
    }
    expect(start).toBe(180);
    for (let cursor = 199; cursor >= 0; cursor -= 1) {
      start = windowStart(start, cursor, 200, 20);
      expect(cursor).toBeGreaterThanOrEqual(start);
      expect(cursor).toBeLessThan(start + 20);
    }
    expect(start).toBe(0);
  });
});

describe("windowSlice", () => {
  const items = ["a", "b", "c", "d", "e"];

  test("a window of the list", () => {
    expect(windowSlice(items, 1, 3)).toEqual(["b", "c", "d"]);
    expect(windowSlice(items, 3, 10)).toEqual(["d", "e"]);
    expect(windowSlice(items, 9, 2)).toEqual([]);
  });

  test("no room, a negative start, fractions", () => {
    expect(windowSlice(items, 0, 0)).toEqual([]);
    expect(windowSlice(items, 0, -1)).toEqual([]);
    expect(windowSlice(items, -3, 2)).toEqual(["a", "b"]);
    expect(windowSlice(items, 1.9, 2.9)).toEqual(["b", "c"]);
  });

  test("the list is not changed", () => {
    windowSlice(items, 1, 2);
    expect(items).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("listLineCount and rowLine", () => {
  test("the scenario: three titles and nine rows", () => {
    const sections = sectionsOf(scenario());
    expect(rowsOf(scenario())).toHaveLength(9);
    expect(listLineCount(sections)).toBe(12);
    expect(rowLine(sections, 0)).toBe(1);
    expect(rowLine(sections, 1)).toBe(3);
    expect(rowLine(sections, 6)).toBe(8);
    expect(rowLine(sections, 7)).toBe(10);
    expect(rowLine(sections, 8)).toBe(11);
  });

  test("a section without rows has no title line", () => {
    const sections = sectionsOf(runsState());
    expect(sections.needs).toHaveLength(0);
    expect(listLineCount(sections)).toBe(6);
    expect(rowLine(sections, 0)).toBe(1);
    expect(rowLine(sections, 2)).toBe(3);
    expect(rowLine(sections, 3)).toBe(5);
  });

  test("what is not a row has no line", () => {
    const sections = sectionsOf(scenario());
    expect(rowLine(sections, -1)).toBe(-1);
    expect(rowLine(sections, 9)).toBe(-1);
    expect(rowLine(sections, 1.5)).toBe(-1);
  });

  test("an empty list is the one line that says so", () => {
    const sections = sectionsOf(scenario(), "no such thing anywhere");
    expect(listLineCount(sections)).toBe(1);
    expect(rowLine(sections, 0)).toBe(-1);
  });
});
