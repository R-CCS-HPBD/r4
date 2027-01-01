/**
 * The Work pane's words and section list — pure (UX review 2026-12-30,
 * tui-classic-persona-10 and tui-classic-rubric-22).
 *
 * What the review saw: the pane was headed "work — agentic control
 * (project: —)"; with no workflow registered it had no "workflows" heading
 * at all, so nothing said the list was empty; and a registered workflow's
 * row began with "▸", the mark of the selection cursor ("▸ ▸ trigger:
 * fit-residuals" when selected).
 */

import { wrapText } from "./text";

/** The selection cursor of the pane's rows: first column, nothing else. */
export const WORK_CURSOR = "▸";

/** The mark of a registered workflow's row (never the cursor's). */
export const WORKFLOW_ROW_GLYPH = "≡";

/** What the pane lists, and whose. With no project chosen there is nothing
 *  to scope by and every row shows. */
export function workHeaderText(scopeAll: boolean, projectId: string | null | undefined): string {
  const what = "Jobs, endpoints and workflows";
  if (scopeAll) return `${what} of all projects`;
  return projectId ? `${what} of project ${projectId}` : `${what} (no project chosen: all are shown)`;
}

export interface WorkflowListState {
  /** The console runs on sample data: the list of registered workflows is
   *  never read there, and "/workflow" is not a command of that mode. */
  offline?: boolean;
  loading: boolean;
  /** Why the list of registered workflows could not be read, if it could not. */
  error: string | null;
}

/** The line under "workflows (0)": not read, loading, failed and empty are
 *  four different things (decision D4), and no line advises a command the
 *  mode does not have (decision D6). */
export function workflowsEmptyText(state: WorkflowListState): string {
  if (state.offline) return "not shown with sample data: no server is connected to read them from";
  if (state.loading) return "loading the registered workflows…";
  if (state.error) return `could not read the registered workflows: ${state.error}. /workflow list tries again`;
  return "none yet · /workflow list shows what is registered · /workflow run <name> starts one";
}

export interface WorkSection<Row> {
  title: string;
  rows: Row[];
  /** Shown, wrapped, under the heading of an empty section; a section
   *  without it is left out while empty. */
  emptyText?: string;
}

export type WorkEntry<Row> =
  | { kind: "header"; text: string }
  | { kind: "note"; text: string }
  | { kind: "row"; row: Row; index: number };

function sectionEntries<Row>(section: WorkSection<Row>, start: number, cols: number): WorkEntry<Row>[] {
  const header: WorkEntry<Row> = { kind: "header", text: `${section.title} (${section.rows.length})` };
  if (section.rows.length > 0) {
    return [header, ...section.rows.map((row, i): WorkEntry<Row> => ({ kind: "row", row, index: start + i }))];
  }
  if (section.emptyText === undefined) return [];
  const notes = wrapText(section.emptyText, Math.max(12, cols - 2), 6);
  return [header, ...notes.map((text): WorkEntry<Row> => ({ kind: "note", text }))];
}

/** The pane's flat list: a heading per section, then its rows (numbered
 *  across sections, the selection's index) or its empty note. */
export function workEntries<Row>(
  sections: readonly WorkSection<Row>[],
  cols: number,
): { list: WorkEntry<Row>[]; count: number } {
  const list: WorkEntry<Row>[] = [];
  let count = 0;
  for (const section of sections) {
    list.push(...sectionEntries(section, count, cols));
    count += section.rows.length;
  }
  return { list, count };
}
