/**
 * Cutting one line of text into rows by display columns (lane UX-S6b).
 * Code and logs are never clipped (plan section 2.2, "Text width"): every
 * character of the line is in some row, in order. Pure.
 */

import { displayWidth, sliceColumns } from "../../../../r4-console-core/src/lib/markdown-wrap";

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
