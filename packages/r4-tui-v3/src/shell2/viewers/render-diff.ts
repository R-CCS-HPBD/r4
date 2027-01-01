/**
 * The body of the diff viewer (lane UX-S6b, task ux-s6b-02): a unified diff
 * with old and new line numbers, soft-wrapped and never clipped. Pure. The
 * text is already clean (`clean.ts`). Styles are the core's names: an added
 * line is `done`, a removed one `failed`, so colour is never the only sign
 * (the `+` and `-` stay).
 */

import { type Line, type Span, type Style, padColumns, span } from "../../../../r4-console-core/src/render/index";
import { numberSideBySideRows, numberedDiffLines } from "../../lib/diff-numbered";
import { type DiffSide, toSideBySide } from "../../lib/parallel-diff";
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
 *
 * From `SIDE_BY_SIDE_MIN` columns of its own (audit D4, 2026-12-24) the
 * diff is drawn in two halves, old on the left and new on the right
 * (`sideBySideLines`); below that it is the unified layout above. The
 * viewer beside the chat is narrower than that at every terminal width up
 * to 240 columns, so side by side is what Enter (the whole page) shows on
 * a wide terminal, as the classic shell chose it from the pane's own width.
 */
export function diffLines(diffText: string, width: number): Line[] {
  if (diffText.trim() === "") return [{ spans: [span(NO_CHANGES, "dim")] }];
  if (Math.floor(width) >= SIDE_BY_SIDE_MIN) return sideBySideLines(diffText, width);
  const text = diffText.endsWith("\n") ? diffText.slice(0, -1) : diffText;
  const rows = numberedDiffLines(text);
  const w = Math.max(1, Math.floor(width));
  const d = gutterDigits(rows);
  const g = 2 * d + 2;
  return rows.flatMap((row) => {
    if (row.kind === "meta") return plainLines(row.text, w, "dim");
    if (row.kind === "hunk") return plainLines(row.text, w, "heading");
    const gutter = `${numberCell(row.oldNo, d)} ${numberCell(row.newNo, d)} `;
    const pieces = wrapColumns(SIDE_SIGN[row.kind] + row.text, Math.max(1, w - g));
    const mark = `${" ".repeat(g - 2)}${WRAP_MARK} `;
    const style = SIDE_STYLE[row.kind];
    return pieces.map((piece, index) => ({
      spans: [span(index === 0 ? gutter : mark, "dim"), span(piece, style)],
    }));
  });
}

/** A line number right-aligned in `digits` columns; blanks for none. */
function numberCell(lineNo: number | null, digits: number): string {
  return (lineNo ?? "").toString().padStart(digits);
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

/** The columns a diff needs of its own before its two sides are drawn
 * beside each other (the classic `preferSideBySide`). */
export const SIDE_BY_SIDE_MIN = 110;
/** Blank columns between the old half and the new half. */
const HALF_GAP = 2;

const SIDE_SIGN: Readonly<Record<DiffSide["kind"], string>> = { add: "+ ", del: "- ", ctx: "  ", empty: "" };
const SIDE_STYLE: Readonly<Record<DiffSide["kind"], DiffPieceStyle>> = { add: "done", del: "failed", ctx: undefined, empty: undefined };

/** One half of a paired row: the line number, the sign, the text wrapped
 * to the half; each row is exactly `cols` columns wide. */
function halfRows(side: DiffSide, lineNo: number | null, digits: number, cols: number): Span[][] {
  const gutter = `${numberCell(lineNo, digits)} `;
  const mark = `${" ".repeat(Math.max(0, digits - 1))}${WRAP_MARK} `;
  const room = Math.max(1, cols - gutter.length);
  if (side.kind === "empty") return [[span(" ".repeat(cols))]];
  return wrapColumns(SIDE_SIGN[side.kind] + side.text, room).map((piece, index) => [span(index === 0 ? gutter : mark, "dim"), span(padColumns(piece, room), SIDE_STYLE[side.kind])]);
}

/** The two halves beside each other; the shorter one is padded with blank rows. */
function pairedLines(left: Span[][], right: Span[][], cols: number): Line[] {
  const blank: Span[] = [span(" ".repeat(cols))];
  return Array.from({ length: Math.max(left.length, right.length) }, (_unused, index) => ({
    spans: [...(left[index] ?? blank), span(" ".repeat(HALF_GAP)), ...(right[index] ?? blank)],
  }));
}

/** The style of a full-width row: a hunk header is a heading, the rest dim. */
function fullStyle(text: string): Style {
  return text.startsWith("@@") ? "heading" : "dim";
}

/**
 * `diffText` in two halves `width` columns wide in all: the old file on
 * the left, the new one on the right, each with its own line numbers. The
 * pairing is the classic one (`lib/parallel-diff.ts`: in a hunk, line k of
 * a removed run sits beside line k of the added run that follows; context
 * is on both sides). A removed line is `failed` with its `-`, an added one
 * `done` with its `+`; a long line wraps inside its half. Headers and hunk
 * marks cross the whole width.
 */
export function sideBySideLines(diffText: string, width: number): Line[] {
  const text = diffText.endsWith("\n") ? diffText.slice(0, -1) : diffText;
  const rows = numberSideBySideRows(toSideBySide(text));
  const w = Math.max(1, Math.floor(width));
  const half = Math.max(1, Math.floor((w - HALF_GAP) / 2));
  const digits = gutterDigits(rows.map((row) => ({ oldNo: row.leftNo, newNo: row.rightNo })));
  return rows.flatMap((row) => {
    if (row.kind === "full") return plainLines(row.text ?? "", w, fullStyle(row.text ?? ""));
    return pairedLines(halfRows(row.left, row.leftNo, digits, half), halfRows(row.right, row.rightNo, digits, half), half);
  });
}
