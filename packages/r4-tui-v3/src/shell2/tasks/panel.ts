/**
 * The Tasks region as rows (plan section 2.2 and mockups [80-D], [120-D]):
 * a full page under 120 columns, a drawer or a dock beside the Thread from
 * 120. Pure: every row text is the core's (`taskRow`), so the terminal
 * shows what the core's text goldens show.
 */

import { sliceColumns } from "../../../../r4-console-core/src/lib/markdown-wrap";
import { MARK, type Row, type Span, type Style, fitTail, justify, span, truncateSpans } from "../../../../r4-console-core/src/render/index";
import { SECTION_TITLES, type SectionId, emptyTasksLine, taskRow } from "../../../../r4-console-core/src/tasks/index";
import type { PanelInput, PanelLine } from "./types";

export const PANEL_TITLE = "Tasks";

export const FILTER_HINT = "type to filter";

export const BORDER = "│";

export const BORDER_ASCII = "|";

const SECTION_ORDER: readonly SectionId[] = ["needs", "running", "done"];

const LINE_STYLES: Readonly<Record<PanelLine["kind"], Style | undefined>> = {
  title: "bold",
  needs: "needsYou",
  running: undefined,
  done: "dim",
  empty: "dim",
};

function listWidth(input: PanelInput): number {
  return Math.max(0, Math.floor(input.width) - (input.mode === "page" ? 0 : 1));
}

function lineSpan(line: PanelLine): Span {
  const style = Object.hasOwn(LINE_STYLES, line.kind) ? LINE_STYLES[line.kind] : undefined;
  return span(line.text, style);
}

function emptyLine(input: PanelInput, width: number): PanelLine {
  return { text: emptyTasksLine(input.filter, width), kind: "empty", row: -1 };
}

function sectionLines(input: PanelInput, id: SectionId, width: number, firstRow: number): PanelLine[] {
  const rows = input.sections[id];
  if (rows.length === 0) return [];
  const title = sliceColumns(` ${SECTION_TITLES[id]} (${input.sections.counts[id]})`, width);
  const lines: PanelLine[] = [{ text: title, kind: "title", row: -1 }];
  rows.forEach((ref, index) => {
    const row = firstRow + index;
    const text = taskRow(ref, width, {
      now: input.now,
      utcOffsetMin: input.utcOffsetMin,
      ascii: input.ascii,
      reducedMotion: input.reducedMotion,
      spinnerFrame: input.spinnerFrame,
      focused: row === input.cursor,
    });
    lines.push({ text, kind: id, row });
  });
  return lines;
}

/**
 * Every line of the list, not cut to the height.
 *
 * - The list width is `input.width` for a page and `input.width - 1` for a
 *   drawer and a dock (never below 0).
 * - For each of `needs`, `running`, `done` that has rows, in that order: one
 *   line of kind `title` with the text
 *   ` ${SECTION_TITLES[id]} (${sections.counts[id]})` cut to the list width
 *   with `sliceColumns`, `row: -1`; then one line per row with the text
 *   `taskRow(ref, listWidth, { now, utcOffsetMin, ascii, reducedMotion, spinnerFrame, focused })`,
 *   the section id as kind, and `row` = the row's index in
 *   `sectionRows(sections)`. `focused` is true only for the row whose index
 *   is `input.cursor`.
 * - No row in any section: one line of kind `empty`, `row: -1`, with the
 *   core's `emptyTasksLine(filter, listWidth)`: the pane state row
 *   ` · no tasks`, or ` · no task matches "<filter>"` when the trimmed
 *   filter is not empty.
 *
 * The texts are exactly those of the core's `sectionLines(sections, listWidth, options)`.
 */
export function panelLines(input: PanelInput): PanelLine[] {
  const width = listWidth(input);
  const lines: PanelLine[] = [];
  let firstRow = 0;
  for (const id of SECTION_ORDER) {
    lines.push(...sectionLines(input, id, width, firstRow));
    firstRow += input.sections[id].length;
  }
  return lines.length > 0 ? lines : [emptyLine(input, width)];
}

function pageRows(lines: readonly PanelLine[], height: number, start: number): Row[] {
  return Array.from({ length: height }, (_, index) => {
    const line = lines[start + index];
    return { region: "thread", spans: line ? [lineSpan(line)] : [] };
  });
}

function sideRows(input: PanelInput, lines: readonly PanelLine[], height: number, start: number): Row[] {
  const border = span(input.ascii ? BORDER_ASCII : BORDER, "border");
  const right = input.filter === "" ? FILTER_HINT : `/ ${input.filter}`;
  const head = justify([span(` ${PANEL_TITLE}`, "bold")], [span(right, "dim")], listWidth(input));
  return Array.from({ length: height }, (_, index) => {
    if (index === 0) return { region: "thread", spans: [border, ...head] };
    const line = lines[start + index - 1];
    return { region: "thread", spans: line ? [border, lineSpan(line)] : [border] };
  });
}

/**
 * The region as exactly `input.height` rows (none when the height is below
 * 1), each `{ region: "thread", spans }`.
 *
 * **Page.** The lines of `panelLines` from index `input.start` (below 0
 * counts as 0), one row each: a single span with the line's text and the
 * style of its kind (`title` → `bold`, `needs` → `needsYou`, `running` → no
 * style, `done` → `dim`, `empty` → `dim`). Rows after the last line have
 * `spans: []`.
 *
 * **Drawer and dock.** Every row starts with the border span
 * `span("│", "border")` (`|` when `input.ascii`).
 * - Row 0 is the head: after the border,
 *   `justify([span(` ${PANEL_TITLE}`, "bold")], [span(right, "dim")], listWidth)`
 *   where `right` is `type to filter` for an empty filter, else
 *   `/ <filter>`.
 * - Rows 1 and on are the lines of `panelLines` from index `input.start`:
 *   the border, then the line's span as on a page. Rows after the last line
 *   are the border alone.
 *
 * No row is wider than `input.width` columns.
 */
export function panelRows(input: PanelInput): Row[] {
  const height = Math.floor(input.height);
  if (height < 1) return [];
  const start = Math.max(0, Math.floor(input.start));
  const lines = panelLines(input);
  return input.mode === "page" ? pageRows(lines, height, start) : sideRows(input, lines, height, start);
}

/**
 * The composer row of the Tasks page ([80-D]: `› type to filter`):
 * `{ region: "composer", spans }` with the spans `span(" › ")` and then
 * `span("type to filter", "dim")` for an empty filter, else the filter; a
 * filter wider than the row shows its end behind `…` (the core's
 * `fitTail`: the typing happens there). At most `width` columns.
 */
export function filterRow(filter: string, width: number): Row {
  const body = filter === "" ? span(FILTER_HINT, "dim") : span(fitTail(filter, width - 3));
  return { region: "composer", spans: truncateSpans([span(` ${MARK.user} `), body], width) };
}
