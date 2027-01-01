/**
 * Text cells of one row of a waiting card (plan card, tool-approval card):
 * the chat column less the card's borders and padding.
 *
 * It is computed from the terminal width the caller reads from
 * useTerminalDims(), so a card that is waiting while the terminal is
 * resized lays its rows out again (UX review 2026-12-30, rubric-03: the
 * synced width of lib/term-width is not reactive, and a card kept the row
 * texts of the old size, clipped at the new edge).
 */

import { workspace } from "../stores";
import { paneBounds } from "./pane-measure";
import { chatColumnWidth } from "./term-width";

/** Borders and padding of a card inside the chat column. */
export const CARD_CHROME_COLS = 8;
const CARD_MIN_COLS = 20;

export function cardLineWidth(termCols: number): number {
  const column = chatColumnWidth(termCols, workspace.paneView !== null, workspace.paneWidthOverride, paneBounds());
  return Math.max(CARD_MIN_COLS, column - CARD_CHROME_COLS);
}

/** The label column of a card's command rows plus its slack. */
const CARD_LABEL_COLS = 10;
const CARD_WRAP_MIN_COLS = 8;

/** Text cells of one wrapped command row of the tool-approval card: the
 * card row less its label column. Live like cardLineWidth, so a card that
 * waits through a narrowing resize wraps its command again instead of
 * cutting it at the new edge. */
export function cardWrapWidth(termCols: number): number {
  const column = chatColumnWidth(termCols, workspace.paneView !== null, workspace.paneWidthOverride, paneBounds());
  return Math.max(CARD_WRAP_MIN_COLS, column - CARD_CHROME_COLS - CARD_LABEL_COLS);
}
