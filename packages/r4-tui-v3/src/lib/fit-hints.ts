/**
 * Rows of hints, chips or counters that WRAP to the width they have (UX
 * review 2026-12-30, decision D7: no control may become unreachable; wrap,
 * do not clip). A row used to be one line cut by the pane edge: "Tab in ·
 * ↵ resume · n new · r rename · p", "Endpoin1   Job1".
 */

import { displayWidth } from "./markdown-wrap";

/** Pack items of `widths` cells into rows of at most `room` cells with
 * `gap` cells between two items. Returns the item indices of each row. An
 * item wider than the room gets a row of its own (the caller truncates). */
export function packRows(widths: readonly number[], room: number, gap: number): number[][] {
  const rows: number[][] = [];
  let used = 0;
  widths.forEach((width, index) => {
    const last = rows[rows.length - 1];
    if (last && used + gap + width <= room) {
      last.push(index);
      used += gap + width;
      return;
    }
    rows.push([index]);
    used = width;
  });
  return rows;
}

/** `parts` joined by `separator` into as few lines of `width` cells as
 * they need; no part is dropped and none is cut unless it alone is wider. */
export function fitHints(parts: readonly string[], width: number, separator = " · "): string[] {
  const shown = parts.filter(Boolean);
  const rows = packRows(shown.map(displayWidth), Math.max(1, width), displayWidth(separator));
  return rows.map((row) => row.map((i) => shown[i]).join(separator));
}
