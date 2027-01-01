/**
 * The rows a document page is made of (`/status`, a row's detail page): a
 * heading, a `label  value` row, a state word in its colour, and the wrap
 * that keeps every word on screen (next-shell parity wave, 2026-12-24).
 * Pure. `status.ts` had the first three to itself; the detail pages of
 * Compute, Settings and Projects draw the same rows.
 *
 * `wrapDoc` is why a document is never cut with `…`: a line wider than the
 * page continues on the next row, under its value column when that column
 * starts in the left half of the page, else `HANG` columns in. An id or a
 * path wider than the room is cut by the row drawing (`doc.ts`), never a
 * sentence.
 */

import { type Span, pad, safeText, span, spansWidth, wrapSpans } from "../../../../r4-console-core/src/render/index";
import { displayWidth } from "../sessions/render-kit";
import type { DocLine } from "./types";

/** The label column of a `label  value` row. */
export const LABEL_WIDTH = 16;
/** A row's left margin. */
export const ROW_INDENT = 3;
/** Where a wrapped row continues when its value column is too far right. */
export const HANG = 4;
/** What a row says for a value nobody reported. */
export const NOT_REPORTED = "not reported";
/** State words that are good news (a readiness check, a source's health). */
export const GOOD_STATES: ReadonlySet<string> = new Set(["ok", "ready", "up", "healthy", "true", "connected", "available", "running", "good"]);

export function heading(text: string): DocLine {
  return [span(` ${safeText(text)}`, "bold")];
}

/** `   label           value`; an empty value reads `unknown`. */
export function row(label: string, value: string, style?: Span["style"]): DocLine {
  const name = safeText(label);
  return [pad(ROW_INDENT), span(name), pad(Math.max(1, LABEL_WIDTH - displayWidth(name))), span(value === "" ? "unknown" : safeText(value), style)];
}

/** A row only when it has a value: a detail page lists what is known. */
export function knownRow(label: string, value: string, style?: Span["style"]): DocLine[] {
  return value === "" ? [] : [row(label, value, style)];
}

/** A state word in the colour of what it says. */
export function stateRow(label: string, value: string): DocLine {
  if (value === "" || value === NOT_REPORTED) return row(label, value, "dim");
  return row(label, value, GOOD_STATES.has(value.toLowerCase()) ? "done" : "failed");
}

/** A dim sentence under a block (what is missing, what to do). */
export function note(text: string): DocLine {
  return [pad(ROW_INDENT), span(safeText(text), "dim")];
}

/** The column a wrapped line continues at: the start of its last span when
 * that is in the left half of the page, else `HANG`. */
function hangOf(line: DocLine, width: number): number {
  const lead = spansWidth(line.slice(0, -1));
  return lead > 0 && lead <= Math.floor(width / 2) ? lead : Math.min(HANG, Math.max(0, width - 1));
}

function wrapOne(line: DocLine, width: number): DocLine[] {
  if (spansWidth(line) <= width) return [line];
  const hang = hangOf(line, width);
  const head = line.slice(0, -1);
  const tail = line.at(-1);
  // A line of one span, or one whose last span starts too far right, wraps whole.
  if (tail === undefined || spansWidth(head) !== hang) {
    return wrapSpans(line, Math.max(1, width - hang)).map((one, index) => (index === 0 ? one : [pad(hang), ...one]));
  }
  return wrapSpans([tail], Math.max(1, width - hang)).map((one, index) => (index === 0 ? [...head, ...one] : [pad(hang), ...one]));
}

/** Every line as rows of at most `width` columns, styles kept. */
export function wrapDoc(lines: readonly DocLine[], width: number): DocLine[] {
  const room = Math.max(1, Math.floor(width));
  return lines.flatMap((line) => wrapOne(line, room));
}
