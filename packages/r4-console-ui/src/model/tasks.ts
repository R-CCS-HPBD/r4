/**
 * The Task tree as list items (plan section 2.6: one tree, Needs you /
 * Running / Done, type to filter, digits answer the selected Ask). Every
 * row's text is the core's `taskRow`; the sections and their order are the
 * core's `taskSections`. Pure. Task w1-06.
 */

import {
  type SectionId,
  type TaskRowRef,
  type TaskSections,
  type ViewState,
  sectionLines,
  sectionRows,
  taskRowParts,
  taskSections,
} from "../core";
import { type KeyPress, type TaskItemsOptions, type TaskKeyResult, type TaskListItem, type TaskListState, isChord } from "../types";

const SECTION_ORDER: readonly SectionId[] = ["needs", "running", "done"];

type RowItem = Extract<TaskListItem, { kind: "row" }>;

/** One row item, paired with its line of `sectionLines`. */
function rowItem(ref: TaskRowRef, index: number, text: string, options: TaskItemsOptions): RowItem {
  const needs = ref.section === "needs";
  const taskId = ref.node?.task.id;
  const key = needs ? `ask:${ref.sid}:${ref.ask.id}` : `task:${ref.sid}:${ref.node.task.id}`;
  return {
    kind: "row",
    key,
    sid: ref.sid,
    ...(taskId === undefined ? {} : { taskId }),
    ...(needs ? { askId: ref.ask.id } : {}),
    depth: ref.depth,
    text,
    focused: index === options.cursor,
    needsYou: needs || taskRowParts(ref, options).needsYou,
  };
}

/** The items of one section, consuming its lines from `lines`. */
function sectionItems(
  sections: TaskSections,
  id: SectionId,
  lines: readonly string[],
  at: { line: number; row: number },
  options: TaskItemsOptions,
): TaskListItem[] {
  const rows = sections[id];
  if (rows.length === 0) return [];
  const items: TaskListItem[] = [{ kind: "section", key: `section:${id}`, text: lines[at.line] }];
  at.line += 1;
  for (const ref of rows) {
    items.push(rowItem(ref, at.row, lines[at.line], options));
    at.line += 1;
    at.row += 1;
  }
  return items;
}

/**
 * The list in `width` columns.
 *
 * `sections = taskSections(state, { now, focusSid, filter })` (core). For
 * each section in the order needs, running, done that has rows: one
 * `section` item, then one `row` item per row of that section. No row in
 * any section: `[]`.
 *
 * The item texts, in order, equal the core's
 * `sectionLines(sections, width, { ...options })` line for line (the
 * section line, then `taskRow(ref, width, { ...options, focused })`).
 *
 * A `section` item: `key` `section:<id>`, `text` its line.
 * A `row` item (refs in `sectionRows(sections)` order; its index there is
 * the row index):
 * - `key`: `ask:<sid>:<ask.id>` under needs, else `task:<sid>:<task.id>`.
 * - `sid`: `ref.sid`. `depth`: `ref.depth`.
 * - `taskId`: the node's task id (no key for a needs row without a node).
 * - `askId`: `ref.ask.id` under needs (no key otherwise).
 * - `focused`: row index === `options.cursor`.
 * - `needsYou`: true under needs; else the core's
 *   `taskRowParts(ref, options).needsYou`.
 * - `text`: as above.
 */
export function taskListItems(state: ViewState, width: number, options: TaskItemsOptions): TaskListItem[] {
  const sections = taskSections(state, options);
  const lines = sectionLines(sections, width, options);
  if (sectionRows(sections).length === 0) return [];
  const at = { line: 0, row: 0 };
  return SECTION_ORDER.flatMap((id) => sectionItems(sections, id, lines, at, options));
}

/** `{ cursor: -1, filter: "" }`. */
export function initialTaskList(): TaskListState {
  return { cursor: -1, filter: "" };
}

/** The row at `cursor`, sections skipped. */
function rowAt(items: readonly TaskListItem[], cursor: number): RowItem | undefined {
  return items.filter((item): item is RowItem => item.kind === "row")[cursor];
}

/** Cursor after a move key; `last` is −1 when there is no row. */
const MOVES: Readonly<Record<string, (cursor: number, last: number) => number>> = {
  ArrowDown: (cursor, last) => Math.min(Math.max(0, cursor + 1), last),
  ArrowUp: (cursor, last) => (last < 0 ? -1 : Math.max(0, cursor - 1)),
  Home: (_cursor, last) => (last < 0 ? -1 : 0),
  End: (_cursor, last) => last,
};

/** Enter on a row (or a click on it): open its Ask, else show its Task. */
export function enterEffect(row: RowItem | undefined): TaskKeyResult["effect"] {
  if (row === undefined) return undefined;
  if (row.askId !== undefined) return { kind: "ask", sid: row.sid, askId: row.askId };
  if (row.taskId !== undefined) return { kind: "enter", sid: row.sid, taskId: row.taskId };
  return undefined;
}

/** ArrowRight: only a Task row (never a Needs you row) opens its Thread. */
function rightEffect(row: RowItem | undefined): TaskKeyResult["effect"] {
  if (row === undefined || row.askId !== undefined || row.taskId === undefined) return undefined;
  return { kind: "enter", sid: row.sid, taskId: row.taskId };
}

/** A digit answers the Ask at the cursor; anywhere else it is filter text. */
function digitEffect(row: RowItem | undefined, key: string): TaskKeyResult["effect"] {
  if (row?.askId === undefined || !/^[1-9]$/.test(key)) return undefined;
  return { kind: "answer", sid: row.sid, askId: row.askId, index: Number(key) - 1 };
}

/** Backspace drops the last code point; a change puts the cursor on row 0. */
function backspaced(state: TaskListState, cursor: number): TaskListState {
  const filter = [...state.filter].slice(0, -1).join("");
  return { cursor: filter === state.filter ? cursor : 0, filter };
}

/** The named keys, before the filter text of a one-character key. */
function namedKey(state: TaskListState, row: RowItem | undefined, press: KeyPress, last: number): TaskKeyResult | undefined {
  const move = Object.hasOwn(MOVES, press.key) ? MOVES[press.key] : undefined;
  if (move) return { state: { ...state, cursor: move(state.cursor, last) }, used: true };
  if (press.key === "Enter") return { state, used: true, effect: enterEffect(row) };
  if (press.key === "ArrowRight") return { state, used: true, effect: rightEffect(row) };
  if (press.key === "ArrowLeft" || press.key === "Escape") return { state, used: true, effect: { kind: "close" } };
  if (press.key === "Backspace") return { state: backspaced(state, state.cursor), used: true };
  const answer = digitEffect(row, press.key);
  if (answer) return { state, used: true, effect: answer };
  return undefined;
}

/**
 * One key in the list. `items` is what `taskListItems` returned for the
 * state's filter; the cursor indexes its ROW items (sections skipped).
 * A cursor past the last row is first clamped to the last row (−1 when
 * there is none).
 *
 * - `isChord(press)`: `{ state, used: false }` (state itself).
 * - `ArrowDown`: cursor + 1, at most the last row (from −1: 0).
 *   `ArrowUp`: cursor − 1, at least 0 (from −1: 0). No row: cursor −1.
 * - `Home`: 0 (−1 with no row). `End`: the last row (−1 with no row).
 * - `Enter` on a needs row (it has `askId`): effect
 *   `{ kind: "ask", sid, askId }`. On another row with a `taskId`:
 *   `{ kind: "enter", sid, taskId }`. No row at the cursor: nothing.
 * - `ArrowRight` on a row with a `taskId` and no `askId`: effect `enter`
 *   as above. Otherwise nothing.
 * - `ArrowLeft`, `Escape`: effect `{ kind: "close" }`.
 * - `1` … `9` while the row at the cursor has an `askId`: effect
 *   `{ kind: "answer", sid, askId, index: n - 1 }`.
 * - `Backspace`: the filter loses its last code point; cursor 0 when the
 *   filter changed.
 * - Any other key of one character (`[...key].length === 1`, digits on a
 *   row without `askId` included): appended to the filter; cursor 0.
 * - anything else: `{ state, used: false }` (state itself).
 * All cases above but the chord and the last one are `used: true`;
 * "nothing" means no effect and the (clamped) state.
 */
export function taskListKey(state: TaskListState, items: readonly TaskListItem[], press: KeyPress): TaskKeyResult {
  if (isChord(press)) return { state, used: false };
  const last = items.filter((item) => item.kind === "row").length - 1;
  const cursor = Math.min(state.cursor, last);
  const clamped = cursor === state.cursor ? state : { ...state, cursor };
  const named = namedKey(clamped, rowAt(items, cursor), press, last);
  if (named) return named;
  if ([...press.key].length !== 1) return { state, used: false };
  return { state: { cursor: 0, filter: `${state.filter}${press.key}` }, used: true };
}
