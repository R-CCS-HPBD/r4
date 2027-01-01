/**
 * The Tasks region as rows (plan section 2.2 and mockups [80-D], [120-D]):
 * a full page under 120 columns, a drawer or a dock beside the Thread from
 * 120. Pure: every row text is the core's (`taskRow`), so the terminal
 * shows what the core's text goldens show.
 */

import { displayWidth, sliceColumns } from "../../../../r4-console-core/src/lib/markdown-wrap";
import { MARK, type Row, SEP, type Span, type Style, fitTail, justify, span, spansWidth, truncateSpans } from "../../../../r4-console-core/src/render/index";
import { SECTION_TITLES, type SectionId, emptyTasksLine, taskRow } from "../../../../r4-console-core/src/tasks/index";
import { type ScopeNote, scopeHint, scopeWords, splitScope } from "./scope";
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

/** Under `no task matches "workflow"`: the workflows are not tasks, their
 * list has its own name (2026-12-30, UX review persona-08). */
export const WORKFLOWS_HINT = " · /workflows lists the workflows";

/** The filter is the start of `workflows` (three letters or more). */
function asksForWorkflows(filter: string): boolean {
  const typed = splitScope(filter).words.trim().toLowerCase();
  return typed.length >= 3 && "workflows".startsWith(typed);
}

function emptyLines(input: PanelInput, width: number): PanelLine[] {
  const first = emptyLine(input, width);
  return asksForWorkflows(input.filter) ? [first, { text: sliceColumns(WORKFLOWS_HINT, width), kind: "empty", row: -1 }] : [first];
}

/** The focus bar of a list with no row to carry it (the core's glyph
 * sets: `▌`, and `|` in ASCII). */
export function emptyFocusLead(ascii = false): string {
  return ` ${ascii ? "|" : MARK.focus}`;
}

function emptyLine(input: PanelInput, width: number): PanelLine {
  const { words } = splitScope(input.filter);
  const where = words.trim() === "" && input.scope?.all === false ? " in this project" : "";
  // 2026-12-30 (rubric-28): the list has the keys and no row to mark.
  const lead = input.focused === true ? emptyFocusLead(input.ascii) : "";
  return { text: sliceColumns(`${lead}${emptyTasksLine(words, width)}${where}`, width), kind: "empty", row: -1 };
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
 *   filter is not empty. A filter that is the start of `workflows` adds a
 *   second line of kind `empty`, `WORKFLOWS_HINT`.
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
  return lines.length > 0 ? lines : emptyLines(input, width);
}

/** The rows the detail takes at the foot of a region `height` tall: its
 * lines and one blank row above them; 0 without detail, or when that would
 * leave the list fewer than three rows. */
export function detailRows(input: Pick<PanelInput, "detail">, height: number): number {
  const count = input.detail?.length ?? 0;
  return count > 0 && height - count - 1 >= 3 ? count + 1 : 0;
}

/** The span of row `index` when it is one of the detail rows at the foot. */
function detailSpan(input: PanelInput, height: number, index: number): Span | null | undefined {
  const taken = detailRows(input, height);
  const at = index - (height - taken);
  if (taken === 0 || at < 0) return undefined;
  const line = at === 0 ? undefined : input.detail?.[at - 1];
  // The lines are wrapped to the list's width by `detailLines`; `sliceColumns` only guards a caller that did not.
  return line ? span(sliceColumns(line.text, listWidth(input)), line.dim ? "dim" : undefined) : null;
}

/** The scope's own row under the head of a drawer or a dock, when it has
 * something to say; a page says it on its prompt row (`filterRow`). */
function noteRow(input: PanelInput): string {
  return input.scope === undefined ? "" : scopeHint(input.scope);
}

/** The rows above the list of a region: none on a page; the title and the
 * filter row of a drawer or a dock, and the scope's hint when it has one. */
export function headRows(input: Pick<PanelInput, "mode" | "scope">): number {
  if (input.mode === "page") return 0;
  return input.scope !== undefined && scopeHint(input.scope) !== "" ? 3 : 2;
}

function headLine(input: PanelInput): Span[] {
  const scope = input.scope === undefined ? [] : [span(`${SEP}${scopeWords(input.scope)}`, "dim")];
  return truncateSpans([span(` ${PANEL_TITLE}`, "bold"), ...scope], listWidth(input));
}

/** ` › type to filter`, or ` › <filter>`: the row every list has for its
 * filter (UX review 2026-12-30, rubric-27: a drawer had the hint at the
 * right of its title, and a typed filter there as `/ <filter>`). */
function headFilter(input: PanelInput): Span[] {
  return filterRow(input.filter, listWidth(input)).spans;
}

function pageRows(input: PanelInput, lines: readonly PanelLine[], height: number, start: number): Row[] {
  return Array.from({ length: height }, (_, index) => {
    const detail = detailSpan(input, height, index);
    if (detail !== undefined) return { region: "thread", spans: detail ? [detail] : [] };
    const line = lines[start + index];
    return { region: "thread", spans: line ? [lineSpan(line)] : [] };
  });
}

function sideRows(input: PanelInput, lines: readonly PanelLine[], height: number, start: number): Row[] {
  const border = span(input.ascii ? BORDER_ASCII : BORDER, "border");
  const above = [headLine(input), headFilter(input), [span(sliceColumns(` ${noteRow(input)}`, listWidth(input)), "dim")]].slice(0, headRows(input));
  return Array.from({ length: height }, (_, index) => {
    const head = above[index];
    if (head !== undefined) return { region: "thread", spans: [border, ...head] };
    const detail = detailSpan(input, height, index);
    if (detail !== undefined) return { region: "thread", spans: detail ? [border, detail] : [border] };
    const line = lines[start + index - above.length];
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
 * - Row 0 is the head: after the border, ` ${PANEL_TITLE}` (`bold`); with
 *   `input.scope` it is followed by ` · this project` or ` · all projects`.
 * - Row 1 is the filter row, as on a page (`filterRow`): ` › type to
 *   filter` for an empty filter, else ` › <filter>` (2026-12-30).
 * - Row 2 is the scope's hint when it has one (`scopeHint`, 2026-12-25).
 * - The rows after those are the lines of `panelLines` from index `input.start`:
 *   the border, then the line's span as on a page. Rows after the last line
 *   are the border alone.
 *
 * **Detail (2026-12-24).** With `input.detail` lines, the last rows of the
 * region are one blank row and then those lines (the first plain, the rest
 * `dim`), in place of list lines; not when the list would keep fewer than
 * three rows (`detailRows`).
 *
 * No row is wider than `input.width` columns.
 */
export function panelRows(input: PanelInput): Row[] {
  const height = Math.floor(input.height);
  if (height < 1) return [];
  const start = Math.max(0, Math.floor(input.start));
  const lines = panelLines(input);
  return input.mode === "page" ? pageRows(input, lines, height, start) : sideRows(input, lines, height, start);
}

/**
 * The composer row of the Tasks page ([80-D]: `› type to filter`):
 * `{ region: "composer", spans }` with the spans `span(" › ")` and then
 * `span("type to filter", "dim")` for an empty filter, else the filter; a
 * filter wider than the row shows its end behind `…` (the core's
 * `fitTail`: the typing happens there). At most `width` columns. With
 * `scope` its words stand at the right, as many as fit beside the filter
 * (2026-12-25).
 */
export function filterRow(filter: string, width: number, scope?: ScopeNote): Row {
  const body = filter === "" ? span(FILTER_HINT, "dim") : span(fitTail(filter, width - 3));
  const typed = truncateSpans([span(` ${MARK.user} `), body], width);
  const words = scope === undefined ? "" : pageScope(scope, width - spansWidth(typed) - 2);
  return { region: "composer", spans: words === "" ? typed : justify(typed, [span(words, "dim")], width) };
}

function pageScope(scope: ScopeNote, room: number): string {
  const hint = scopeHint(scope);
  const words = scopeWords(scope);
  return [hint === "" ? words : `${words}${SEP}${hint}`, hint, words].find((text) => displayWidth(text) <= room) ?? "";
}
