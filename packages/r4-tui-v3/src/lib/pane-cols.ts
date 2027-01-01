/**
 * Inner columns of the docked pane: its MEASURED box (the percentage
 * estimate lays out narrower: c3-tui D-2), the estimate only before the
 * first measurement. Moved out of routes/sessions.tsx so every pane wraps
 * and truncates to the same width (UX review 2026-12-30, rubric-08).
 */

import { paneBounds } from "./pane-measure";
import { PANE_CHROME_COLS } from "./session-row";
import { paneContentWidth } from "./term-width";

export function paneInnerCols(): number {
  const measured = paneBounds().width;
  return measured > 0 ? measured - PANE_CHROME_COLS : paneContentWidth(PANE_CHROME_COLS);
}
