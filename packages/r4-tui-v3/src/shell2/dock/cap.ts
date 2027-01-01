/**
 * The dock cap (plan section 2.2: "capped so the Thread keeps at least 12
 * rows at 80x24; a taller card scrolls inside itself"; since 2026-12-30 a
 * card that asks about more than that shows takes rows from the Thread).
 * Pure.
 */

import { type Row, CARD_MIN_ROWS } from "../../../../r4-console-core/src/render/index";

/**
 * Rows the dock may take on a screen of `height` rows of which `fixed`
 * are taken by the header, the live line, the composer and the footer.
 *
 * `left = max(0, height - fixed)` is what the Thread and the dock share.
 * The Thread keeps half the screen, `floor(height / 2)` rows (12 at
 * 80x24). On a screen too short for that the dock still gets
 * `CARD_MIN_ROWS` (the smallest card), but never more than `left`:
 *
 *   min(left, max(CARD_MIN_ROWS, left - floor(height / 2)))
 *
 * Examples: (24, 4) → 8; (24, 3) → 9; (40, 4) → 16; (10, 4) → 3;
 * (5, 4) → 1; (4, 4) → 0; (3, 4) → 0.
 *
 * `need` (UX review 2026-12-30, finding rubric-03: at 80x24 a card showed
 * the header of a diff and hid its changed lines and the policy warning
 * while 14 rows of older Thread stayed): the rows the focused card needs
 * to show all of what it asks about. The dock may then take the Thread
 * down to `THREAD_MIN_ROWS` rows, and no more than the card needs:
 *
 *   max(<the number above>, min(left - THREAD_MIN_ROWS, need))
 *
 * Examples: (24, 4, 13) → 13; (24, 4, 40) → 17; (24, 4, 5) → 8;
 * (10, 4, 40) → 3.
 */
export function dockCap(height: number, fixed: number, need?: number): number {
  const left = Math.max(0, height - fixed);
  const half = Math.min(left, Math.max(CARD_MIN_ROWS, left - Math.floor(height / 2)));
  if (need === undefined) return half;
  return Math.max(half, Math.min(left - THREAD_MIN_ROWS, need));
}

/** What the Thread keeps under a card that needs the rows: the end of the
 * answer the card belongs to stays in view. */
export const THREAD_MIN_ROWS = 3;

/**
 * The Thread in exactly `room` rows: the LAST `room` rows of `whole` when
 * it is longer; when it is shorter, all of `whole` followed by blank rows
 * (`{ region: "thread", spans: [] }`, a new object for each). `room` of 0
 * or less: `[]`. When `focus` identifies a row, it stays inside the crop.
 * Returns a new array; `whole` is not changed.
 */
export function fitThread(whole: readonly Row[], room: number, focus?: string): Row[] {
  if (room <= 0) return [];
  const selected = focus === undefined ? -1 : whole.findIndex((row) => row.id === focus);
  if (selected >= 0 && whole.length > room) {
    const start = Math.min(selected, whole.length - room);
    return whole.slice(start, start + room);
  }
  if (whole.length >= room) return whole.slice(whole.length - room);
  const blanks = Array.from({ length: room - whole.length }, (): Row => ({ region: "thread", spans: [] }));
  return [...whole, ...blanks];
}

export interface Placed {
  thread: Row[];
  dock: Row[];
}

/**
 * Put another dock into a laid-out frame without changing its height.
 * `current` holds the Thread and dock regions as laid out now; together
 * they have `total = current.thread.length + current.dock.length` rows.
 *
 * - `dock`: the rows of the new dock; when there are more than `total`,
 *   only its LAST `total` rows.
 * - `thread`: `fitThread(whole, total - dock.length, focus)`, where `whole` is
 *   every row of the Thread, not cut to the screen.
 *
 * So `thread.length + dock.length === total` always. New arrays; no
 * argument is changed.
 */
export function placeDock(current: Placed, whole: readonly Row[], dock: readonly Row[], focus?: string): Placed {
  const total = current.thread.length + current.dock.length;
  const nextDock = dock.length > total ? dock.slice(dock.length - total) : [...dock];
  return { thread: fitThread(whole, total - nextDock.length, focus), dock: nextDock };
}
