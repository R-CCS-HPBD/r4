/**
 * The body of the diff viewer (lane UX-S6b, task ux-s6b-02): a unified diff
 * with old and new line numbers, soft-wrapped and never clipped. Pure. The
 * text is already clean (`clean.ts`). Styles are the core's names: an added
 * line is `done`, a removed one `failed`, so colour is never the only sign
 * (the `+` and `-` stay).
 */

import { type Line, type Style, span } from "../../../../r4-console-core/src/render/index";
import { numberedDiffLines } from "../../lib/diff-numbered";
import { WRAP_MARK } from "./types";
import { wrapColumns } from "./wrap";

/** The body of an empty diff. */
export const NO_CHANGES = "no changes";

/**
 * `diffText` as display lines `width` columns wide.
 *
 * - `diffText` that is `""` after `trim()`: `[{ spans: [span(NO_CHANGES, "dim")] }]`.
 * - One trailing `"\n"` is dropped; then the rows are
 *   `numberedDiffLines(text)` (`../../lib/diff-numbered.ts`).
 * - `w = Math.max(1, Math.floor(width))`.
 * - `d` = the number of digits of the largest `oldNo` or `newNo` of any row
 *   (`String(max).length`); 1 when no row has a number.
 * - The gutter of a numbered row is
 *   `(oldNo ?? "").toString().padStart(d) + " " + (newNo ?? "").toString().padStart(d) + " "`
 *   (`g = 2 * d + 2` columns), style `dim`.
 *
 * | Row kind | First line | Next lines (the wrap) |
 * |---|---|---|
 * | `meta` | `{ spans: [span(piece, "dim")] }` with the pieces of `wrapColumns(text, w)` | the same shape |
 * | `hunk` | `{ spans: [span(piece, "heading")] }`, pieces of `wrapColumns(text, w)` | the same shape |
 * | `add` | `[span(gutter, "dim"), span(piece, "done")]`, pieces of `wrapColumns("+ " + text, Math.max(1, w - g))` | `[span(" ".repeat(g - 2) + WRAP_MARK + " ", "dim"), span(piece, "done")]` |
 * | `del` | as `add` with `"- "` and style `failed` | as `add` with style `failed` |
 * | `ctx` | as `add` with `"  "` (two blanks) and no style (`span(piece)`) | as `add`, no style on the piece |
 *
 * `text` is the row's text as `numberedDiffLines` gives it (no sign for
 * add, del and ctx; the whole line for meta and hunk). A meta or hunk row
 * whose text is `""` is `{ spans: [] }`.
 */
export function diffLines(diffText: string, width: number): Line[] {
  if (diffText.trim() === "") return [{ spans: [span(NO_CHANGES, "dim")] }];
  const text = diffText.endsWith("\n") ? diffText.slice(0, -1) : diffText;
  const rows = numberedDiffLines(text);
  const w = Math.max(1, Math.floor(width));
  const d = gutterDigits(rows);
  const g = 2 * d + 2;
  return rows.flatMap((row) => {
    if (row.kind === "meta" || row.kind === "hunk") {
      return plainLines(row.text, w, row.kind === "meta" ? "dim" : "heading");
    }
    const gutter = `${(row.oldNo ?? "").toString().padStart(d)} ${(row.newNo ?? "")
      .toString()
      .padStart(d)} `;
    const sign = row.kind === "add" ? "+ " : row.kind === "del" ? "- " : "  ";
    const style: DiffPieceStyle = row.kind === "add" ? "done" : row.kind === "del" ? "failed" : undefined;
    const pieces = wrapColumns(sign + row.text, Math.max(1, w - g));
    const mark = `${" ".repeat(g - 2)}${WRAP_MARK} `;
    return pieces.map((piece, index) => ({
      spans: [span(index === 0 ? gutter : mark, "dim"), span(piece, style)],
    }));
  });
}

/** The style of a numbered row's piece. Exported for the task's own use. */
export type DiffPieceStyle = Extract<Style, "done" | "failed"> | undefined;

/** The digit count of the widest line number in `rows`; 1 with none. */
function gutterDigits(rows: readonly { oldNo: number | null; newNo: number | null }[]): number {
  let max = 0;
  for (const row of rows) max = Math.max(max, row.oldNo ?? 0, row.newNo ?? 0);
  return max === 0 ? 1 : String(max).length;
}

/** A meta or hunk row: full-width pieces, one style, no gutter. */
function plainLines(text: string, w: number, style: Style): Line[] {
  if (text === "") return [{ spans: [] }];
  return wrapColumns(text, w).map((piece) => ({ spans: [span(piece, style)] }));
}
