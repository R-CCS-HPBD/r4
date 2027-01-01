/** Lane UX-S6b, task ux-s6b-07: where the viewer sits (plan section 2.2). */

import { describe, expect, test } from "bun:test";
import { viewerCols, viewerPlacement } from "../../src/shell2/viewers/placement";

describe("viewerPlacement", () => {
  test("under 100 columns: a full page, whatever Tasks does", () => {
    const page = { mode: "page" as const, sideWidth: 80, threadWidth: 0, tasksRows: 0, viewerRows: 21 };
    expect(viewerPlacement(80, 21, false)).toEqual(page);
    expect(viewerPlacement(80, 21, true)).toEqual(page);
    expect(viewerPlacement(99, 5, false)).toEqual({ ...page, sideWidth: 99, viewerRows: 5 });
  });

  test("100 to 139: a column of 38 % of the terminal, never narrower than the Tasks drawer", () => {
    const drawer = { mode: "drawer" as const, tasksRows: 0, viewerRows: 28 };
    expect(viewerPlacement(100, 28, false)).toEqual({ ...drawer, sideWidth: 38, threadWidth: 62 });
    expect(viewerPlacement(110, 28, true)).toEqual({ ...drawer, sideWidth: 41, threadWidth: 69 });
    expect(viewerPlacement(120, 28, false)).toEqual({ ...drawer, sideWidth: 45, threadWidth: 75 });
    expect(viewerPlacement(139, 28, true)).toEqual({ ...drawer, sideWidth: 52, threadWidth: 87 });
  });

  test("140 to 159: 45 % (2026-12-24: it was the Tasks drawer's 40, which cut a run's summary and cost line)", () => {
    const drawer = { mode: "drawer" as const, tasksRows: 0, viewerRows: 38 };
    expect(viewerPlacement(140, 38, false)).toEqual({ ...drawer, sideWidth: 63, threadWidth: 77 });
    expect(viewerPlacement(159, 38, true)).toEqual({ ...drawer, sideWidth: 71, threadWidth: 88 });
  });

  test("160 and wider with Tasks shown: Tasks on top, the viewer below, one column of 45 %", () => {
    expect(viewerPlacement(180, 48, true)).toEqual({ mode: "below", sideWidth: 81, threadWidth: 99, tasksRows: 19, viewerRows: 29 });
    expect(viewerPlacement(160, 10, true)).toEqual({ mode: "below", sideWidth: 72, threadWidth: 88, tasksRows: 4, viewerRows: 6 });
  });

  test("a short column gives the viewer its rows first; Tasks may get none", () => {
    expect(viewerPlacement(180, 8, true)).toEqual({ mode: "below", sideWidth: 81, threadWidth: 99, tasksRows: 2, viewerRows: 6 });
    expect(viewerPlacement(180, 4, true)).toEqual({ mode: "below", sideWidth: 81, threadWidth: 99, tasksRows: 0, viewerRows: 4 });
  });

  test("160 and wider with Tasks off: the column to itself", () => {
    expect(viewerPlacement(200, 48, false)).toEqual({ mode: "drawer", sideWidth: 90, threadWidth: 110, tasksRows: 0, viewerRows: 48 });
  });

  test("the column is never narrower than the Tasks column it replaces, and the Thread keeps 40 columns", () => {
    for (const width of [100, 104, 119, 120, 139, 140, 159, 160, 240]) {
      const cols = viewerCols(width);
      expect(cols).toBeGreaterThanOrEqual(width < 160 ? Math.min(40, Math.floor(0.38 * width)) : 44);
      expect(width - cols).toBeGreaterThanOrEqual(40);
    }
  });

  test("zoom (Enter): the whole page at every width, Tasks or not", () => {
    const page = { mode: "page" as const, threadWidth: 0, tasksRows: 0 };
    expect(viewerPlacement(140, 37, false, true)).toEqual({ ...page, sideWidth: 140, viewerRows: 37 });
    expect(viewerPlacement(180, 47, true, true)).toEqual({ ...page, sideWidth: 180, viewerRows: 47 });
    expect(viewerPlacement(80, 21, false, true)).toEqual({ ...page, sideWidth: 80, viewerRows: 21 });
  });

  test("odd inputs: a fraction is floored, junk counts as 0 columns and 1 row", () => {
    expect(viewerPlacement(130.9, 20.7, false)).toEqual({ mode: "drawer", sideWidth: 49, threadWidth: 81, tasksRows: 0, viewerRows: 20 });
    expect(viewerPlacement(Number.NaN, Number.NaN, false)).toEqual({ mode: "page", sideWidth: 0, threadWidth: 0, tasksRows: 0, viewerRows: 1 });
    expect(viewerPlacement(-5, 0, true)).toEqual({ mode: "page", sideWidth: 0, threadWidth: 0, tasksRows: 0, viewerRows: 1 });
  });
});
