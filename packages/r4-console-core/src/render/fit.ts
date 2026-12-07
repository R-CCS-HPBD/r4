/**
 * One line of text fitted to a number of terminal columns. Every cut is
 * counted in display columns (`displayWidth`: a CJK character is two), never
 * in UTF-16 units, and never splits a grapheme. A cut is marked with `…`.
 *
 * | Helper | Keeps | Use |
 * |---|---|---|
 * | `fitEnd` | the start | a title, a description |
 * | `fitTail` | the end | a field being typed in: the typing happens there |
 * | `fitMiddle` | both ends | a path, an id: the name and the root both say something |
 * | `padColumns` | everything | a column of a table |
 */

import { displayWidth, sliceColumns } from "../lib/markdown-wrap";
import { MARK } from "./glyphs";

const SEGMENTS = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function graphemes(text: string): string[] {
  return Array.from(SEGMENTS.segment(text), (one) => one.segment);
}

/** The longest end of `text` that paints in at most `cols` columns. */
function tailColumns(text: string, cols: number): string {
  const parts = graphemes(text);
  let start = parts.length;
  let used = 0;
  while (start > 0 && used + displayWidth(parts[start - 1] ?? "") <= cols) {
    start -= 1;
    used += displayWidth(parts[start] ?? "");
  }
  return parts.slice(start).join("");
}

/** `text` when it fits in `cols` columns; else its start and `…`, at most
 * `cols` columns in all ("" when `cols` is 0 or less). */
export function fitEnd(text: string, cols: number): string {
  if (displayWidth(text) <= cols) return text;
  if (cols <= 0) return "";
  return `${sliceColumns(text, cols - 1).replace(/[\s…]+$/u, "")}${MARK.more}`;
}

/** `text` when it fits in `cols` columns; else `…` and the longest end of
 * `text` that fits in `cols - 1` columns ("" when `cols` is 0 or less). */
export function fitTail(text: string, cols: number): string {
  if (displayWidth(text) <= cols) return text;
  if (cols <= 0) return "";
  return `${MARK.more}${tailColumns(text, cols - 1)}`;
}

/** `text` when it fits in `cols` columns; else its start, `…` and its end.
 * The end gets the larger half: the last part of a path is its name. */
export function fitMiddle(text: string, cols: number): string {
  if (displayWidth(text) <= cols) return text;
  if (cols <= 0) return "";
  const room = cols - 1;
  const tail = tailColumns(text, Math.ceil(room / 2));
  return `${sliceColumns(text, room - displayWidth(tail))}${MARK.more}${tail}`;
}

/** `text` with blanks after it up to `cols` columns; a text that is wider
 * is returned whole (cut it first with `fitEnd`). */
export function padColumns(text: string, cols: number): string {
  return `${text}${" ".repeat(Math.max(0, cols - displayWidth(text)))}`;
}
