/**
 * Approval card on a short terminal (c3-tui 2026-10-21, item 5).
 *
 * The card never shrank (flexShrink 0) and the chat panel clips at its
 * bottom, so below ~26 rows a long command pushed the key legend, the
 * [Y]es/[N]o rows and the composer off screen: at 12 rows only the first
 * four command lines showed and nothing said which keys answer. When the
 * card's natural height does not fit, the card goes TIGHT: it takes the
 * chat panel's whole body (the composer yields — the card is a modal input
 * layer, the composer has no keys meanwhile), the command (and diff) rows
 * scroll in the space left, and the key legend stays pinned under them.
 * What the card does not need stays with the transcript above it
 * (tightCardFit).
 */

import { createSignal } from "solid-js";
import { chromeRowsSaved } from "./chat-chrome";

/** Rows the chat column spends outside the card in its normal layout: tab
 * strip, status bar, panel padding (2), title, the gaps around the
 * transcript and card (2), the hint row and its gap (2), the composer (3).
 * A short terminal spends fewer (lib/chat-chrome chromeRowsSaved). */
export const CHAT_CHROME_ROWS = 13;
/** Transcript rows the normal layout keeps beside the card at minimum. */
export const MIN_TRANSCRIPT_ROWS = 2;

/** Does a card of `cardRows` natural rows need the tight layout? */
export function approvalNeedsTight(termRows: number, cardRows: number): boolean {
  return cardRows > termRows - (CHAT_CHROME_ROWS - chromeRowsSaved(termRows)) - MIN_TRANSCRIPT_ROWS;
}

/** Natural rows of the card: padding (2) + heading + extra info rows +
 * the context block (capped, + its marker row) + the inline diff block +
 * the option rows (1 margin + one per row of lib/approval-options
 * approvalRows: once / always / reject with feedback / reject) + the line
 * under them + margin below. */
export function approvalCardRows(parts: {
  extraRows: number;
  previewRows: number;
  previewCap: number;
  diffRows: number;
  rowCount: number;
}): number {
  const preview = Math.min(parts.previewRows, parts.previewCap) + (parts.previewRows > parts.previewCap ? 1 : 0);
  const options = 1 + parts.rowCount;
  return 2 + 1 + parts.extraRows + preview + parts.diffRows + options + 1 + 1;
}

/** Rows a tight card has: the terminal less the tab strip, the status bar,
 * the chat panel's padding (2) and title, and the gap under the title. */
export const TIGHT_CHROME_ROWS = 6;
/** Command rows a tight card keeps on screen beside its option rows. */
export const TIGHT_MIN_PREVIEW_ROWS = 4;

/** Does a tight card still have room for its option rows (heading + the
 * command rows + the rows + the pinned legend)? Below that only the legend
 * names the keys. A command shorter than TIGHT_MIN_PREVIEW_ROWS needs only
 * its own rows: at 12 terminal rows a one-line command was left six blank
 * rows while the answers were folded into one line (UX review 2026-12-30,
 * rubric-28). */
export function tightShowsRows(termRows: number, rowCount: number, extraRows = 0, commandRows = TIGHT_MIN_PREVIEW_ROWS): boolean {
  const needed = Math.max(1, Math.min(commandRows, TIGHT_MIN_PREVIEW_ROWS));
  // One more for the hint row under the card: the way to help outranks
  // the rows, whose keys the one-line legend names as well.
  return tightPreviewRows(termRows, rowCount, extraRows) >= needed + 1;
}

/** Rows a tight card has for the command once its heading, info rows,
 * option rows (0 when only the legend names the keys) and legend are drawn. */
export function tightPreviewRows(termRows: number, shownRowCount: number, extraRows = 0): number {
  return termRows - tightChromeRows(termRows) - 2 - extraRows - shownRowCount;
}

/** How a tight card spends its rows. */
export interface TightCardFit {
  /** The option rows are drawn (else the one-line legend names the keys). */
  rowsShown: boolean;
  /** The hint row under the card ("F12 help") is drawn. */
  hintRow: boolean;
  /** Rows of the command area: the command's own rows, or fewer and scrolled. */
  previewRows: number;
}

/** The tight card takes the rows it needs and no more: the command area is
 * as tall as the command (or what is left, scrolled), the option rows come
 * back as soon as they fit, and the rest goes to the conversation above
 * the card (rubric-28: the card filled the chat column with blank rows).
 * The hint row stays under it (rubric-10: the way to help at every size);
 * it yields in one case only, when its row is the one that lets a command
 * be read whole without scrolling. */
export function tightCardFit(termRows: number, rowCount: number, extraRows: number, commandRows: number): TightCardFit {
  const rowsShown = tightShowsRows(termRows, rowCount, extraRows, commandRows);
  // Without the option rows their blank row above is free as well.
  const area = tightPreviewRows(termRows, rowsShown ? rowCount : 0, extraRows) + (rowsShown ? 0 : 1);
  const hintRow = area >= 2 && commandRows !== area;
  const room = Math.max(1, area - (hintRow ? 1 : 0));
  return { rowsShown, hintRow, previewRows: Math.max(1, Math.min(commandRows, room)) };
}

/** A short terminal has no title, padding rows or gap (lib/chat-chrome):
 * its tight card is left the tab strip, the status bar and one spare row. */
function tightChromeRows(termRows: number): number {
  return chromeRowsSaved(termRows) > 0 ? 3 : TIGHT_CHROME_ROWS;
}

const [tight, setTight] = createSignal(false);

/** True while a pending approval card renders in its tight layout. */
export function approvalTight(): boolean {
  return tight();
}

/** The card publishes its layout (idempotent). */
export function publishApprovalTight(value: boolean): void {
  if (tight() !== value) setTight(value);
}

const [hintRoom, setHintRoom] = createSignal(false);

/** True while the tight card on screen leaves a row for the hint row. */
export function approvalTightHintRoom(): boolean {
  return hintRoom();
}

/** The card publishes whether it can spare that row (idempotent). */
export function publishApprovalHintRoom(value: boolean): void {
  if (hintRoom() !== value) setHintRoom(value);
}
