/**
 * Cutting one line of text into rows by display columns (lane UX-S6b).
 * Code and logs are never clipped (plan section 2.2, "Text width"): every
 * character of the line is in some row, in order. Pure.
 */

import { displayWidth, sliceColumns } from "../../../../r4-console-core/src/lib/markdown-wrap";
import { type Line, type Span, pad, spansWidth, wrapSpans } from "../../../../r4-console-core/src/render/index";

/** The longest head of `text` that paints in at most `cols` columns, and
 * the rest. A head is never empty while `text` is not: a character wider
 * than `cols` (or any character when `cols` is below 1) goes alone. */
export function splitColumns(text: string, cols: number): [string, string] {
  if (text === "") return ["", ""];
  let head = sliceColumns(text, Math.max(0, Math.floor(cols)));
  if (head === "") head = Array.from(text)[0] ?? "";
  return [head, text.slice(head.length)];
}

/** `text` as rows of at most `cols` columns each (a lone character wider
 * than `cols` is one row). The empty line is one empty row. */
export function wrapColumns(text: string, cols: number): string[] {
  if (text === "" || displayWidth(text) <= cols) return [text];
  const rows: string[] = [];
  let rest = text;
  while (rest !== "") {
    const [head, tail] = splitColumns(rest, cols);
    rows.push(head);
    rest = tail;
  }
  return rows;
}

/** Rows after the first of a wrapped line start this many columns in. */
export const HANG_INDENT = 2;

/**
 * One line of a viewer as rows of at most `width` columns, styles kept: a
 * line that fits is one row; a longer one wraps at words and its later rows
 * hang `indent` columns in, so they read as the same row (2026-12-24: a
 * run's summary, a step's detail and the cost line were cut at the edge of
 * the column with `…`, and what was cut could be read nowhere).
 */
export function wrapLine(spans: readonly Span[], width: number, indent = HANG_INDENT): Line[] {
  const w = Math.max(1, Math.floor(width));
  if (spansWidth(spans) <= w) return [{ spans: [...spans] }];
  const hang = Math.max(0, Math.min(indent, w - 1));
  return wrapSpans(spans, w - hang).map((row, index) => ({ spans: index === 0 || hang === 0 ? row : [pad(hang), ...row] }));
}

interface PartRows {
  rows: Span[][];
  /** The row being filled, and its width. */
  current: Span[];
  used: number;
}

function closeRow(acc: PartRows): void {
  if (acc.current.length > 0) acc.rows.push(acc.current);
  acc.current = [];
  acc.used = 0;
}

/** A part wider than a row: wrapped at its words, its last row stays open. */
function placeLong(acc: PartRows, part: readonly Span[], room: number): void {
  const pieces = wrapSpans(part, room);
  for (const piece of pieces.slice(0, -1)) acc.rows.push(piece);
  acc.current = [...(pieces.at(-1) ?? [])];
  acc.used = spansWidth(acc.current);
}

function placePart(acc: PartRows, part: readonly Span[], sep: Span, w: number, hang: number): void {
  const width = spansWidth(part);
  const room = acc.rows.length === 0 ? w : w - hang;
  const joined = acc.used + spansWidth([sep]) + width;
  if (acc.current.length > 0 && joined <= room) {
    acc.current.push(sep, ...part);
    acc.used = joined;
    return;
  }
  closeRow(acc);
  // The first row has the whole width; the later ones hang.
  const fresh = acc.rows.length === 0 ? w : w - hang;
  if (width > fresh) return placeLong(acc, part, w - hang);
  acc.current = [...part];
  acc.used = width;
}

/**
 * A line made of parts (`name · state · 3m12s · id`) as rows of at most
 * `width` columns: the parts of one row are joined with `sep`, and a row
 * breaks between two parts, never inside one (2026-12-24: `wrapLine` broke
 * a run's summary inside `graph (5 steps · ✓` / `2 ⠋ 1 ◦ 2)`). A part wider
 * than a row wraps at its words. Rows after the first hang `indent` columns
 * in. Empty parts are left out; no part at all is one empty row.
 */
export function wrapParts(parts: readonly (readonly Span[])[], width: number, sep: Span, indent = HANG_INDENT): Line[] {
  const w = Math.max(1, Math.floor(width));
  const hang = Math.max(0, Math.min(indent, w - 1));
  const acc: PartRows = { rows: [], current: [], used: 0 };
  for (const part of parts) if (spansWidth(part) > 0) placePart(acc, part, sep, w, hang);
  closeRow(acc);
  if (acc.rows.length === 0) return [{ spans: [] }];
  return acc.rows.map((row, index) => ({ spans: index === 0 || hang === 0 ? row : [pad(hang), ...row] }));
}
