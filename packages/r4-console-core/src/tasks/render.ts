/**
 * The Tasks list as lines of text: the pure renderer behind the TUI's plain
 * mode and the renderer-independent goldens (`tests/golden/tasks`), shared
 * with the web tests.
 *
 * Every row is printed: nothing is capped here, a client that scrolls shows
 * a window of these lines.
 */

import { displayWidth, sliceColumns } from "../lib/markdown-wrap";
import { asciiRow } from "../render/ascii";
import { spansText } from "../render/spans";
import { stateRowSpans } from "../render/state-row";
import type { ViewState } from "../view/state";
import { type RowOptions, taskRow } from "./row";
import { SECTION_TITLES, type SectionId, type SectionOptions, type TaskSections, sectionRows, taskSections } from "./sections";

export interface TaskListOptions extends SectionOptions, RowOptions {
  /** Index into `sectionRows` of the row that has the focus bar. */
  cursor?: number;
}

const SECTION_ORDER: readonly SectionId[] = ["needs", "running", "done"];

function clip(text: string, width: number): string {
  return displayWidth(text) <= width ? text : sliceColumns(text, Math.max(0, width));
}

/** The one line of a list with no row, as the pane state row every client
 * prints (`render/state-row.ts`): ` · no tasks`, or under a filter
 * ` · no task matches "<filter>"`; at most `width` columns. */
export function emptyTasksLine(filter: string | undefined, width: number, ascii = false): string {
  const typed = (filter ?? "").trim();
  const text = typed === "" ? "no tasks" : `no task matches "${typed}"`;
  const spans = stateRowSpans({ kind: "empty", text }, { width: Math.max(0, width) });
  return spansText(ascii ? asciiRow({ spans }).spans : spans);
}

/** The lines of sections already selected, so a client that keeps the
 * sections for its cursor renders the same rows it navigates. */
export function sectionLines(sections: TaskSections, width: number, options: TaskListOptions): string[] {
  const focused = sectionRows(sections)[options.cursor ?? -1];
  const lines: string[] = [];
  for (const id of SECTION_ORDER) {
    const rows = sections[id];
    if (rows.length === 0) continue;
    lines.push(clip(` ${SECTION_TITLES[id]} (${sections.counts[id]})`, width));
    for (const ref of rows) lines.push(taskRow(ref, width, { ...options, focused: ref === focused }));
  }
  return lines.length > 0 ? lines : [emptyTasksLine(options.filter, width, options.ascii)];
}

/** The Tasks list of every session in `width` columns. */
export function renderTaskLines(state: ViewState, width: number, options: TaskListOptions): string[] {
  return sectionLines(taskSections(state, options), width, options);
}
