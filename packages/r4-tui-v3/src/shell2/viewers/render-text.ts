/**
 * The body of the file, log and terminal viewers (lane UX-S6b, task
 * ux-s6b-01): text as lines, soft-wrapped and never clipped (plan section
 * 2.2, "Text width"). Pure. The text is already clean (`clean.ts`): no
 * control character but `\n`.
 */

import { type Line, span } from "../../../../r4-console-core/src/render/index";
import { WRAP_MARK } from "./types";
import { splitColumns, wrapColumns } from "./wrap";

export interface TextOptions {
  /** A line-number gutter (the file viewer). */
  numbers?: boolean;
}

/**
 * `text` as display lines `width` columns wide.
 *
 * - `text === ""` gives `[]`. One trailing `"\n"` is dropped first (so
 *   `"a\n"` is one source line); then the text is split on `"\n"`.
 * - `w = Math.max(1, Math.floor(width))`.
 *
 * **Without numbers.** Each source line gives one or more lines:
 * - The first line is the head of `splitColumns(source, w)`, as one
 *   unstyled span: `{ spans: [span(head)] }`. An empty source line gives
 *   `{ spans: [] }`.
 * - The rest of the source (the tail of that split) is cut with
 *   `wrapColumns(rest, Math.max(1, w - 2))`; each piece is the line
 *   `{ spans: [span(WRAP_MARK + " ", "dim"), span(piece)] }`.
 *
 * **With numbers.** `d` is the number of digits of the count of source
 * lines (`String(count).length`). Each source line `i` (0-based):
 * - is cut with `wrapColumns(source, Math.max(1, w - d - 1))`;
 * - its first piece is `{ spans: [span(String(i + 1).padStart(d) + " ", "dim"), span(piece)] }`;
 *   an empty source line is `{ spans: [span(String(i + 1).padStart(d) + " ", "dim")] }`;
 * - every next piece is `{ spans: [span(" ".repeat(d - 1) + WRAP_MARK + " ", "dim"), span(piece)] }`.
 *
 * No span is ever an empty string except as written above. Every character
 * of the text is in exactly one span, in order.
 */
export function textLines(text: string, width: number, options: TextOptions = {}): Line[] {
  if (text === "") return [];
  const w = Math.max(1, Math.floor(width));
  const sources = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
  if (options.numbers) return numberedLines(sources, w, String(sources.length).length);
  return sources.flatMap((source) => plainLines(source, w));
}

/** One source line without a gutter: the head full width, the rest under
 * the wrap mark. */
function plainLines(source: string, w: number): Line[] {
  if (source === "") return [{ spans: [] }];
  const [head, rest] = splitColumns(source, w);
  const lines: Line[] = [{ spans: [span(head)] }];
  for (const piece of wrapColumns(rest, Math.max(1, w - 2))) {
    if (piece !== "") lines.push({ spans: [span(WRAP_MARK + " ", "dim"), span(piece)] });
  }
  return lines;
}

/** Every source line with its number in a dim gutter `d` digits wide. */
function numberedLines(sources: readonly string[], w: number, d: number): Line[] {
  return sources.flatMap((source, i) => {
    const gutter = span(String(i + 1).padStart(d) + " ", "dim");
    if (source === "") return [{ spans: [gutter] }];
    const pieces = wrapColumns(source, Math.max(1, w - d - 1));
    const lines: Line[] = [{ spans: [gutter, span(pieces[0] ?? "")] }];
    const mark = span(" ".repeat(d - 1) + WRAP_MARK + " ", "dim");
    for (const piece of pieces.slice(1)) lines.push({ spans: [{ ...mark }, span(piece)] });
    return lines;
  });
}
