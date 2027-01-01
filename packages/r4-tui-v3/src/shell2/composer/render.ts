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
import { displayWidth } from "../../../../r4-console-core/src/lib/markdown-wrap";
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
  const spans: Span[] = [span(" ".repeat(INDENT)), span(mark, selected ? "bold" : undefined), span(label, selected ? "bold" : undefined)];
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

/** The keys of the near matches of a mistyped name: Enter runs none of
 * them, so it is not named (2026-12-30: the row said `Enter run` and Enter
 * answered `Unknown slash command`). */
export const NEAR_KEYS = "Tab completes the first · ↑↓ choose";
/** The keys of a list where no row is what was typed, and the typed line
 * is a command itself (`/keys`, which has no row). */
export const TYPED_KEYS = "Enter runs what is typed · ↑↓ choose a row";

/** `not a command · Tab completes the first · ↑↓ choose · 2 near matches`,
 * dim: under a slash list with no highlighted row, however short. The
 * keys come before the count: a narrow composer cuts the end. */
export function nearRow(popup: ComposerPopup, width: number): Row {
  const lead = " ".repeat(INDENT + 2);
  const forms = popup.mistyped ? nearForms(popup.total) : TYPED_FORMS;
  // Fewer words, never fewer keys: the longest form the row holds (every
  // character of a form is one cell wide).
  const words = forms.find((form) => lead.length + form.length <= width) ?? (forms[forms.length - 1] as string);
  return { region: "composer", spans: truncateSpans([span(`${lead}${words}`, "dim")], width) };
}

/** The same keys in fewer words, for a narrow composer (2026-12-31: at 40
 * columns the row was cut before `↑↓`). */
export const NEAR_KEYS_SHORT = "Tab first · ↑↓ choose";
export const TYPED_KEYS_SHORT = "Enter runs typed · ↑↓ choose";
const TYPED_FORMS: readonly string[] = [TYPED_KEYS, TYPED_KEYS_SHORT, "Enter typed · ↑↓ row"];

function nearForms(total: number): string[] {
  const count = total === 1 ? "1 near match" : `${total} near matches`;
  return [
    `not a command · ${NEAR_KEYS} · ${count}`,
    `not a command · ${NEAR_KEYS}`,
    `not a command · ${NEAR_KEYS_SHORT}`,
    `no command · ${NEAR_KEYS_SHORT}`,
    NEAR_KEYS_SHORT,
  ];
}

/** The keys of the `@file` list, after its count. */
export const MENTION_KEYS = "↑↓ · Tab or Enter completes";

/** `3 of 12 matches · ↑↓ · Tab or Enter completes`, dim (audit G36,
 * 2026-12-24: the classic title said `N matches`); `1 match` alone has no
 * position. With more matches than the popup holds: `3 of 24 shown, 310
 * matches`, so the user knows to type more. */
export function mentionCounterRow(popup: ComposerPopup, width: number): Row {
  const held = popup.rows.length;
  const count = popup.total === 1 ? "1 match" : `${popup.index + 1} of ${held}${popup.total > held ? ` shown, ${popup.total}` : ""} matches`;
  const text = `${" ".repeat(INDENT + 2)}${count} · ${MENTION_KEYS}`;
  return { region: "composer", spans: truncateSpans([span(text, "dim")], width) };
}

function popupCounter(popup: ComposerPopup, width: number): Row[] {
  if (popup.kind === "mention") return [mentionCounterRow(popup, width)];
  if (popup.index < 0) return [nearRow(popup, width)];
  return popup.total > POPUP_ROWS ? [counterRow(popup, width)] : [];
}

export function popupRows(popup: ComposerPopup, width: number): Row[] {
  const start = windowStart(popup.index, popup.rows.length);
  const rows = popup.rows.slice(start, start + POPUP_ROWS).map((row, offset) => popupRow(row, start + offset === popup.index, width));
  return [...rows, ...popupCounter(popup, width)];
}

/** The most rows an argument hint takes. */
export const HINT_ROWS_MAX = 3;

/** `text` in rows of at most `room` columns, broken between words. */
function wrapHint(text: string, room: number): string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of text.split(/\s+/u).filter((one) => one !== "")) {
    const next = current === "" ? word : `${current} ${word}`;
    if (current !== "" && displayWidth(next) > room) {
      lines.push(current);
      current = word;
    } else current = next;
  }
  return current === "" ? lines : [...lines, current];
}

/** The argument hint of the draft (`/login <token> — sign in`), dim. A
 * hint longer than the row wraps between words, on at most
 * `HINT_ROWS_MAX` rows (UX review 2026-12-30, rubric-25: at 120 columns
 * the usage of `/job` ended in `history; l…`); only a hint longer than
 * that is cut, at the end of its last row. */
export function hintRows(hint: string, width: number): Row[] {
  const lead = " ".repeat(INDENT + 2);
  const lines = wrapHint(hint, Math.max(10, width - lead.length));
  const shown = lines.length > HINT_ROWS_MAX ? [...lines.slice(0, HINT_ROWS_MAX - 1), lines.slice(HINT_ROWS_MAX - 1).join(" ")] : lines;
  return shown.map((line): Row => ({ region: "composer", spans: truncateSpans([span(`${lead}${line}`, "dim")], width) }));
}

/** One row of hint (a hint known to be short: `SHELL_HINT`). */
export function hintRow(hint: string, width: number): Row {
  return { region: "composer", spans: truncateSpans([span(`${" ".repeat(INDENT + 2)}${hint}`, "dim")], width) };
}

export function searchRow(search: NonNullable<ComposerView["search"]>, width: number): Row {
  const found = search.match === null ? span("no match", "dim") : span(search.match.split("\n")[0] as string);
  const spans = [span(`${" ".repeat(INDENT)}history search '${search.query}': `, "dim"), found];
  return { region: "composer", spans: truncateSpans(spans, width) };
}

/** What a `!command` draft does, said where the placeholder cannot be (a
 * typed draft has none): audit G35, 2026-12-24. */
export const SHELL_HINT = "local shell · enter runs it here · the output goes to the agent";

/** The rows between the queued messages and the prompt. */
export function assistRows(view: ComposerView, width: number): Row[] {
  if (view.readOnly) return [];
  if (view.search) return [searchRow(view.search, width)];
  if (view.shell) return [hintRow(SHELL_HINT, width)];
  const rows = view.popup ? popupRows(view.popup, width) : [];
  return view.hint ? [...rows, ...hintRows(view.hint, width)] : rows;
}

/** The prompt rows for a draft: ` › ` (` $ ` for a `!command`) and the
 * text (at most 8 rows), the placeholder, or the read-only label. */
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
