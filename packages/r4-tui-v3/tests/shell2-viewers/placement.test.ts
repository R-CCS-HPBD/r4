/** Lane UX-S6b, task ux-s6b-07: where the viewer sits (plan section 2.2). */

import { describe, expect, test } from "bun:test";
import { viewerPlacement } from "../../src/shell2/viewers/placement";

describe("viewerPlacement", () => {
  test("under 100 columns: a full page, whatever Tasks does", () => {
    const page = { mode: "page" as const, sideWidth: 80, threadWidth: 0, tasksRows: 0, viewerRows: 21 };
    expect(viewerPlacement(80, 21, false)).toEqual(page);
    expect(viewerPlacement(80, 21, true)).toEqual(page);
    expect(viewerPlacement(99, 5, false)).toEqual({ ...page, sideWidth: 99, viewerRows: 5 });
  });

  test("lane L4 (plan P6): 100 to 119 is the Tasks drawer's table, 38 % up to 40", () => {
    const drawer = { mode: "drawer" as const, tasksRows: 0, viewerRows: 28 };
    expect(viewerPlacement(100, 28, false)).toEqual({ ...drawer, sideWidth: 38, threadWidth: 62 });
    expect(viewerPlacement(110, 28, true)).toEqual({ ...drawer, sideWidth: 40, threadWidth: 70 });
    expect(viewerPlacement(119, 28, false)).toEqual({ ...drawer, sideWidth: 40, threadWidth: 79 });
  });

  test("120 to 159: the drawer of 40, in place of Tasks", () => {
    const drawer = { mode: "drawer" as const, sideWidth: 40, threadWidth: 80, tasksRows: 0, viewerRows: 38 };
    expect(viewerPlacement(120, 38, false)).toEqual(drawer);
    expect(viewerPlacement(120, 38, true)).toEqual(drawer);
    expect(viewerPlacement(159, 38, true)).toEqual({ ...drawer, threadWidth: 119 });
  });

  test("160 and wider with Tasks shown: Tasks on top, the viewer below, one column of 44", () => {
    expect(viewerPlacement(180, 48, true)).toEqual({ mode: "below", sideWidth: 44, threadWidth: 136, tasksRows: 19, viewerRows: 29 });
    expect(viewerPlacement(160, 10, true)).toEqual({ mode: "below", sideWidth: 44, threadWidth: 116, tasksRows: 4, viewerRows: 6 });
  });

  test("a short column gives the viewer its rows first; Tasks may get none", () => {
    expect(viewerPlacement(180, 8, true)).toEqual({ mode: "below", sideWidth: 44, threadWidth: 136, tasksRows: 2, viewerRows: 6 });
    expect(viewerPlacement(180, 4, true)).toEqual({ mode: "below", sideWidth: 44, threadWidth: 136, tasksRows: 0, viewerRows: 4 });
  });

  test("160 and wider with Tasks off: a column of 44 to itself", () => {
    expect(viewerPlacement(200, 48, false)).toEqual({ mode: "drawer", sideWidth: 44, threadWidth: 156, tasksRows: 0, viewerRows: 48 });
  });

  test("odd inputs: a fraction is floored, junk counts as 0 columns and 1 row", () => {
    expect(viewerPlacement(130.9, 20.7, false)).toEqual({ mode: "drawer", sideWidth: 40, threadWidth: 90, tasksRows: 0, viewerRows: 20 });
    expect(viewerPlacement(Number.NaN, Number.NaN, false)).toEqual({ mode: "page", sideWidth: 0, threadWidth: 0, tasksRows: 0, viewerRows: 1 });
    expect(viewerPlacement(-5, 0, true)).toEqual({ mode: "page", sideWidth: 0, threadWidth: 0, tasksRows: 0, viewerRows: 1 });
  });
});
