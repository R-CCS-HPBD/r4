/**
 * Where the Tasks region is (plan section 2.2, "Side region"). Pure.
 * It never opens by itself: only `open` (Ctrl+T) and the setting place it.
 */

import { DOCK_COLS, DOCK_FROM, PAGE_BELOW, type Placement, type SideMode, type TasksSetting, drawerCols } from "./types";

/**
 * The placement of Tasks in a terminal `width` columns wide.
 *
 * | Width | Result |
 * |---|---|
 * | under 100 | `page` (sideWidth = width, threadWidth = 0) when `open`, else `none`. The setting does not matter. |
 * | 100 to 159 | `drawer` of `drawerCols(width)` columns (`min(40, floor(0.38 * width))`) when `open` or the setting is `docked`, else `none`. |
 * | 160 and wider | `dock` of 44 columns when `open` or the setting is `auto` or `docked`; with `off` and not `open`, `none`. |
 *
 * `none` is `{ mode: "none", sideWidth: 0, threadWidth: width }`. For a
 * drawer and a dock `threadWidth` is `width - sideWidth`. A width that is
 * not a finite number, or is below 0, counts as 0; a fraction is floored.
 */
export function sidePlacement(width: number, setting: TasksSetting, open: boolean): Placement {
  const w = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
  if (w < PAGE_BELOW) {
    return open ? { mode: "page", sideWidth: w, threadWidth: 0 } : none(w);
  }
  if (w < DOCK_FROM) {
    return open || setting === "docked" ? side("drawer", w, drawerCols(w)) : none(w);
  }
  return open || setting !== "off" ? side("dock", w, DOCK_COLS) : none(w);
}

function none(width: number): Placement {
  return { mode: "none", sideWidth: 0, threadWidth: width };
}

function side(mode: SideMode, width: number, cols: number): Placement {
  return { mode, sideWidth: cols, threadWidth: width - cols };
}
