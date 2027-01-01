/**
 * Where the viewer sits (lane UX-S6b, task ux-s6b-07; plan section 2.2,
 * "Side region", Artifact viewer column). Pure. The column widths are lane
 * UX-S4's (`../tasks/types.ts`), so Tasks and the viewer share one column.
 */

import { resolvePaneCols } from "../../../../r4-console-core/src/lib/pane-layout";
import { DOCK_COLS, DOCK_FROM, PAGE_BELOW, drawerCols } from "../tasks/types";
import { TASKS_MIN_ROWS, VIEWER_MIN_ROWS, type ViewerPlacement } from "./types";

/**
 * The columns of the viewer's column at `width` (100 and wider): the pane's
 * share of the terminal (`resolvePaneCols`: 38 % under 140 columns, 45 %
 * from 140, the Thread keeps at least 40), never narrower than the Tasks
 * column it replaces (`drawerCols` under 160, `DOCK_COLS` from 160).
 *
 * 2026-12-24: until then a viewer took the Tasks column's 40 or 44 columns
 * at every width, so a run's summary, its step rows and its cost line were
 * cut on a 180-column terminal that showed them whole at 80.
 */
export function viewerCols(width: number): number {
  const w = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
  const tasks = w < DOCK_FROM ? drawerCols(w) : DOCK_COLS;
  return Math.max(tasks, resolvePaneCols(w, null));
}

/**
 * The placement of a viewer in a terminal `width` columns wide, with
 * `height` rows for the region (what is between the header and the footer
 * for a column; the caller takes the page's status row off for a page).
 * `tasksShown`: the Tasks column is on screen (from 160 columns, the
 * `tasks:` setting is not `off`, or Ctrl+T opened it). `zoom`: the user
 * widened the viewer to the whole page (Enter).
 *
 * `w` = `width` floored, 0 when not a finite number or below 0;
 * `h` = `Math.max(1, Math.floor(height))` (1 when not a finite number);
 * `c` = `viewerCols(w)`.
 *
 * | Width | Result |
 * |---|---|
 * | `w < PAGE_BELOW` (100), or `zoom` | `{ mode: "page", sideWidth: w, threadWidth: 0, tasksRows: 0, viewerRows: h }` |
 * | `PAGE_BELOW <= w < DOCK_FROM` (160) | `{ mode: "drawer", sideWidth: c, threadWidth: w - c, tasksRows: 0, viewerRows: h }` |
 * | `w >= DOCK_FROM`, not `tasksShown` | the same drawer |
 * | `w >= DOCK_FROM`, `tasksShown` | `{ mode: "below", sideWidth: c, threadWidth: w - c, tasksRows: t, viewerRows: h - t }` |
 *
 * where `t = Math.max(0, Math.min(Math.max(TASKS_MIN_ROWS, Math.floor(h * 2 / 5)), h - VIEWER_MIN_ROWS))`.
 */
export function viewerPlacement(width: number, height: number, tasksShown: boolean, zoom = false): ViewerPlacement {
  const w = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
  const h = Number.isFinite(height) ? Math.max(1, Math.floor(height)) : 1;
  if (w < PAGE_BELOW || zoom) {
    return { mode: "page", sideWidth: w, threadWidth: 0, tasksRows: 0, viewerRows: h };
  }
  const cols = viewerCols(w);
  return w >= DOCK_FROM && tasksShown ? below(w, cols, h) : column("drawer", w, cols, h);
}

/** A right column the viewer has to itself: no Tasks rows above it. */
function column(mode: "drawer", width: number, cols: number, height: number): ViewerPlacement {
  return { mode, sideWidth: cols, threadWidth: width - cols, tasksRows: 0, viewerRows: height };
}

/** Tasks on top, the viewer under it, in one right column of `cols`. */
function below(width: number, cols: number, height: number): ViewerPlacement {
  const wanted = Math.max(TASKS_MIN_ROWS, Math.floor((height * 2) / 5));
  const tasksRows = Math.max(0, Math.min(wanted, height - VIEWER_MIN_ROWS));
  return {
    mode: "below",
    sideWidth: cols,
    threadWidth: width - cols,
    tasksRows,
    viewerRows: height - tasksRows,
  };
}
