/**
 * The Activity log's Output tab: what is shown of the backend command
 * lines. A line longer than the pane used to be cut at the pane's edge
 * with no mark, and the cut took the part that mattered ("Job details for
 * fx-job-1" without " failed: …"; UX review 2026-12-30, rubric-19). Each
 * line is wrapped to the pane's width instead, newest first, a few rows
 * per line, and a line that still does not fit ends in "…". When older
 * lines do not fit, the last row says how many there are.
 */

import { wrapText } from "./text";

/** Rows one output line may take. */
export const OUTPUT_ROWS_PER_LINE = 3;

/** One line as rows of at most `cols` columns; "…" marks a cut. */
export function outputLineRows(line: string, cols: number): string[] {
  const width = Math.max(12, cols);
  const all = wrapText(line, width, OUTPUT_ROWS_PER_LINE + 1);
  if (all.length <= OUTPUT_ROWS_PER_LINE) return all;
  const rows = all.slice(0, OUTPUT_ROWS_PER_LINE);
  const last = rows[OUTPUT_ROWS_PER_LINE - 1]!;
  rows[OUTPUT_ROWS_PER_LINE - 1] = `${last.slice(0, width - 1)}…`;
  return rows;
}

/** The row that stands for the lines that are not shown. */
export function earlierLinesRow(count: number): string {
  return `… ${count} earlier ${count === 1 ? "line" : "lines"} not shown`;
}

/** The rows of the Output tab: whole lines only, newest first, as many as
 * fit in `maxRows` (always the newest one). Continuation rows are indented.
 * When lines are left out, the last row counts them (it has a row kept
 * free, so it is inside `maxRows` too). */
export function outputRows(lines: readonly string[], cols: number, maxRows: number): string[] {
  const out: string[] = [];
  let shown = 0;
  for (const line of lines) {
    const rows = outputLineRows(line, cols - 2).map((row, i) => (i === 0 ? row : `  ${row}`));
    const room = shown + 1 < lines.length ? maxRows - 1 : maxRows;
    if (shown > 0 && out.length + rows.length > room) break;
    out.push(...rows);
    shown += 1;
  }
  if (shown < lines.length) out.push(earlierLinesRow(lines.length - shown));
  return out;
}
