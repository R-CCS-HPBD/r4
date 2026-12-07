/**
 * Where the viewer sits (lane UX-S6b, task ux-s6b-07; plan section 2.2,
 * "Side region", Artifact viewer column). Pure. The column widths are lane
 * UX-S4's (`../tasks/types.ts`), so Tasks and the viewer share one column.
 */

import { DOCK_COLS, DOCK_FROM, PAGE_BELOW, drawerCols } from "../tasks/types";
import { TASKS_MIN_ROWS, VIEWER_MIN_ROWS, type ViewerPlacement } from "./types";

/**
 * The placement of a viewer in a terminal `width` columns wide, with
 * `height` rows for the region (what is between the header and the footer
 * for a column; the caller takes the page's status row off for a page).
 * `tasksShown`: the Tasks column is on screen (from 160 columns, the
 * `tasks:` setting is not `off`, or Ctrl+T opened it).
 *
 * `w` = `width` floored, 0 when not a finite number or below 0;
 * `h` = `Math.max(1, Math.floor(height))` (1 when not a finite number).
 *
 * | Width | Result |
 * |---|---|
 * | `w < PAGE_BELOW` (100) | `{ mode: "page", sideWidth: w, threadWidth: 0, tasksRows: 0, viewerRows: h }` |
 * | `PAGE_BELOW <= w < DOCK_FROM` (160) | `{ mode: "drawer", sideWidth: drawerCols(w), threadWidth: w - drawerCols(w), tasksRows: 0, viewerRows: h }` (`min(40, floor(0.38 * w))`, the Tasks drawer's table) |
 * | `w >= DOCK_FROM`, not `tasksShown` | `{ mode: "drawer", sideWidth: DOCK_COLS, threadWidth: w - DOCK_COLS, tasksRows: 0, viewerRows: h }` |
 * | `w >= DOCK_FROM`, `tasksShown` | `{ mode: "below", sideWidth: DOCK_COLS, threadWidth: w - DOCK_COLS, tasksRows: t, viewerRows: h - t }` |
 *
 * where `t = Math.max(0, Math.min(Math.max(TASKS_MIN_ROWS, Math.floor(h * 2 / 5)), h - VIEWER_MIN_ROWS))`.
 */
export function viewerPlacement(width: number, height: number, tasksShown: boolean): ViewerPlacement {
  const w = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
  const h = Number.isFinite(height) ? Math.max(1, Math.floor(height)) : 1;
  if (w < PAGE_BELOW) {
    return { mode: "page", sideWidth: w, threadWidth: 0, tasksRows: 0, viewerRows: h };
  }
  if (w < DOCK_FROM) {
    return column("drawer", w, drawerCols(w), h);
  }
  return tasksShown ? below(w, h) : column("drawer", w, DOCK_COLS, h);
}

/** A right column the viewer has to itself: no Tasks rows above it. */
function column(mode: "drawer", width: number, cols: number, height: number): ViewerPlacement {
  return { mode, sideWidth: cols, threadWidth: width - cols, tasksRows: 0, viewerRows: height };
}

/** Tasks on top, the viewer under it, in one right column of `DOCK_COLS`. */
function below(width: number, height: number): ViewerPlacement {
  const wanted = Math.max(TASKS_MIN_ROWS, Math.floor((height * 2) / 5));
  const tasksRows = Math.max(0, Math.min(wanted, height - VIEWER_MIN_ROWS));
  return {
    mode: "below",
    sideWidth: DOCK_COLS,
    threadWidth: width - DOCK_COLS,
    tasksRows,
    viewerRows: height - tasksRows,
  };
}
