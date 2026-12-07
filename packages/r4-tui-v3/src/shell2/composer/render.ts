/**
 * The composer as rows of styled text (pure). The queued rows and the
 * prompt rows come from the core's builders (`queuedRows`, `composerRows`),
 * so the console prints the same strings as the plain renderer and the web;
 * this module adds the rows only a live composer has: the completion popup
 * and the Ctrl+R search line.
 */

import {
  type Row,
  type Span,
  INDENT,
  MARK,
  composerRows,
  makeCtx,
  queuedRows,
  rowText,
  span,
  truncateSpans,
} from "../../../../r4-console-core/src/render";
import { staleSessionView } from "../../../../r4-console-core/src/view/state";
import type { ComposerPopup, ComposerView, PopupRow } from "./types";

/** Popup rows on screen; the window follows the highlighted row. */
export const POPUP_ROWS = 6;

/** The core's builders read a view; the composer's rows need none of it. */
const NO_VIEW = staleSessionView("composer");

/** `   › also plot the histogram      (queued · ↑ to edit)`, dim: at most
 * three rows, the newest last (Up takes that one back). */
export function queuedComposerRows(queued: readonly string[], width: number): Row[] {
  return queuedRows(makeCtx(NO_VIEW, width, { queued }));
}

function popupRow(row: PopupRow, selected: boolean, width: number): Row {
  const mark = selected ? `${MARK.selected} ` : "  ";
  // `…`: the command takes arguments (the classic palette's mark).
  const label = row.needsArgs ? `${row.label} …` : row.label;
  const spans: Span[] = [span(" ".repeat(INDENT)), span(`${mark}${label}`, selected ? "bold" : undefined)];
  if (row.detail) spans.push(span(`  ${row.detail}`, "dim"));
  return { region: "composer", spans: truncateSpans(spans, width) };
}

/** First row of the window that keeps `index` on screen. */
function windowStart(index: number, count: number): number {
  return Math.max(0, Math.min(index - POPUP_ROWS + 1, count - POPUP_ROWS));
}

/** The keys of the slash list, after its counter. */
export const POPUP_KEYS = "↑↓ PgUp/PgDn · Tab complete · Enter run";

/** `3 of 92 · ↑↓ PgUp/PgDn · Tab complete · Enter run`, dim: shown when
 * the slash list has more rows than its window. */
export function counterRow(popup: ComposerPopup, width: number): Row {
  const text = `${" ".repeat(INDENT + 2)}${popup.index + 1} of ${popup.total} · ${POPUP_KEYS}`;
  return { region: "composer", spans: truncateSpans([span(text, "dim")], width) };
}

export function popupRows(popup: ComposerPopup, width: number): Row[] {
  const start = windowStart(popup.index, popup.rows.length);
  const rows = popup.rows.slice(start, start + POPUP_ROWS).map((row, offset) => popupRow(row, start + offset === popup.index, width));
  const counted = popup.kind === "slash" && popup.total > POPUP_ROWS;
  return counted ? [...rows, counterRow(popup, width)] : rows;
}

/** The argument hint of the draft (`/login <token> — sign in`), dim. */
export function hintRow(hint: string, width: number): Row {
  return { region: "composer", spans: truncateSpans([span(`${" ".repeat(INDENT + 2)}${hint}`, "dim")], width) };
}

export function searchRow(search: NonNullable<ComposerView["search"]>, width: number): Row {
  const found = search.match === null ? span("no match", "dim") : span(search.match.split("\n")[0] as string);
  const spans = [span(`${" ".repeat(INDENT)}history search '${search.query}': `, "dim"), found];
  return { region: "composer", spans: truncateSpans(spans, width) };
}

/** The rows between the queued messages and the prompt. */
export function assistRows(view: ComposerView, width: number): Row[] {
  if (view.readOnly) return [];
  if (view.search) return [searchRow(view.search, width)];
  const rows = view.popup ? popupRows(view.popup, width) : [];
  return view.hint ? [...rows, hintRow(view.hint, width)] : rows;
}

/** The prompt rows for a draft: ` › ` and the text (at most 8 rows), the
 * placeholder, or the read-only label. */
export function promptRows(view: ComposerView, text: string, width: number): Row[] {
  if (view.readOnly) return [{ region: "composer", spans: [span(`${" ".repeat(INDENT)}${view.readOnly}`, "dim")] }];
  return composerRows(makeCtx(NO_VIEW, width, { input: text }));
}

export interface ComposerFrame {
  view: ComposerView;
  text: string;
  queued: readonly string[];
  width: number;
}

/** Every row of the composer, top to bottom. */
export function composerFrameRows(frame: ComposerFrame): Row[] {
  return [
    ...queuedComposerRows(frame.queued, frame.width),
    ...assistRows(frame.view, frame.width),
    ...promptRows(frame.view, frame.text, frame.width),
  ];
}

/** The same rows as text without trailing blanks (the headless harness). */
export function composerLines(frame: ComposerFrame): string[] {
  return composerFrameRows(frame).map(rowText);
}
