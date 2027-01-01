/**
 * The keys of the Tasks list (plan section 2.7: arrows, Enter, Left and
 * Right fold, typing filters, `.` verbs, digits answer the selected Ask, Esc
 * closes). A pure reducer: `listKey(list, chord, ctx)` returns the next
 * state and at most one effect for the mount to run.
 */

import { PLAN_KIND, PLAN_STEP_PREFIX, type TaskRowRef, type TreeRowRef } from "../../../../r4-console-core/src/tasks/index";
import type { Ask } from "../../../../r4-console-core/src/view/index";
import { rowKey } from "./row-key";
import { FILTER_MAX, type ListContext, type ListEffect, type ListResult, type TasksListState } from "./types";

/** `.` on a row that has no verb. */
export const NO_VERBS = "nothing to do on this task";

export const PLAN_NOT_ENTERED = "the plan is shown in the Thread";
/** Enter on the plan of record or one of its steps (2026-12-24, audit
 * TODO-2, D14): there is no page behind it and nothing to steer, and its
 * steps are not in the Thread. */
export const PLAN_RECORD_HINT = "the plan of record: the agent keeps it; ask in the chat to change a step";

export function initialList(): TasksListState {
  return { cursor: null, filter: "", folds: {} };
}

/** The index in `rows` of the row whose `rowKey` is `list.cursor`; 0 when
 * the cursor is null or names no row; -1 when `rows` is empty. */
export function cursorIndex(list: TasksListState, rows: readonly TaskRowRef[]): number {
  if (rows.length === 0) return -1;
  if (list.cursor === null) return 0;
  const index = rows.findIndex((ref) => rowKey(ref) === list.cursor);
  return index < 0 ? 0 : index;
}

type Handler = (list: TasksListState, ctx: ListContext) => ListResult;

function selected(list: TasksListState, ctx: ListContext): TaskRowRef | undefined {
  const index = cursorIndex(list, ctx.rows);
  return index < 0 ? undefined : ctx.rows[index];
}

function cursorKey(list: TasksListState, cursor: string): TasksListState {
  return list.cursor === cursor ? list : { ...list, cursor };
}

function moveTo(list: TasksListState, ctx: ListContext, index: number): ListResult {
  if (ctx.rows.length === 0) return { list };
  const clamped = Math.max(0, Math.min(ctx.rows.length - 1, index));
  const ref = ctx.rows[clamped];
  return ref ? { list: cursorKey(list, rowKey(ref)) } : { list };
}

function moveBy(list: TasksListState, ctx: ListContext, delta: number): ListResult {
  if (ctx.rows.length === 0) return { list };
  return moveTo(list, ctx, cursorIndex(list, ctx.rows) + delta);
}

function pageSize(page: number): number {
  return Math.max(1, Math.floor(page));
}

function setFilter(list: TasksListState, filter: string): ListResult {
  return filter === list.filter ? { list } : { list: { ...list, filter } };
}

function appendFilter(list: TasksListState, text: string): ListResult {
  if ([...list.filter].length >= FILTER_MAX) return { list };
  return setFilter(list, list.filter + text);
}

function typeCharacter(list: TasksListState, chord: string): ListResult {
  if ([...chord].length !== 1 || chord < " " || chord === "\x7f") return { list };
  return appendFilter(list, chord);
}

function askOf(ref: TaskRowRef): Ask | undefined {
  return ref.section === "needs" ? ref.ask : ref.node.ask;
}

function answerDigit(list: TasksListState, ctx: ListContext, chord: string): ListResult {
  const ref = selected(list, ctx);
  if (!ref) return typeCharacter(list, chord);
  const ask = askOf(ref);
  const option = ask?.options[Number(chord) - 1];
  if (!ask || !option) return typeCharacter(list, chord);
  return { list, effect: { kind: "answer", sid: ref.sid, askId: ask.id, optionId: option.id } };
}

function isAnswerDigit(chord: string): boolean {
  return chord.length === 1 && chord >= "1" && chord <= "9";
}

function isFolded(list: TasksListState, ref: TreeRowRef): boolean {
  const key = rowKey(ref);
  return Object.hasOwn(list.folds, key) ? list.folds[key] === true : ref.node.folded;
}

function setFold(list: TasksListState, ref: TreeRowRef, folded: boolean): TasksListState {
  const key = rowKey(ref);
  return { ...list, cursor: key, folds: { ...list.folds, [key]: folded } };
}

function parentKey(rows: readonly TaskRowRef[], index: number, ref: TreeRowRef): string | undefined {
  for (let above = index - 1; above >= 0; above -= 1) {
    const candidate = rows[above];
    if (candidate.section === "needs" || candidate.section !== ref.section || candidate.sid !== ref.sid) continue;
    if (candidate.node.children.some((child) => child.task.id === ref.node.task.id)) return rowKey(candidate);
  }
  return undefined;
}

/** What Enter and `.` do on a row (2026-12-25): the footer names only a
 * key that does something there. The plan of record is read in place. */
export interface RowCan {
  open: boolean;
  actions: boolean;
}

export function rowCan(ref: TaskRowRef | undefined): RowCan {
  if (ref === undefined) return { open: false, actions: false };
  const plan = ref.node?.task.kind === PLAN_KIND;
  return { open: ref.section === "needs" || !(plan || ref.node.task.id.startsWith(PLAN_STEP_PREFIX)), actions: ref.node !== undefined && !plan };
}

const enter: Handler = (list, ctx) => {
  const ref = selected(list, ctx);
  if (!ref) return { list };
  if (ref.section === "needs") {
    const node = ref.node;
    // A run at a manual gate has no Ask (2026-12-25): Enter opens the run.
    if (!ref.ask) return { list, effect: { kind: "enter", sid: ref.sid, taskId: ref.node.task.id } };
    if (!node || node.task.kind === PLAN_KIND) return { list, effect: { kind: "focusAsk", sid: ref.sid, askId: ref.ask.id } };
    return { list, effect: { kind: "enter", sid: ref.sid, taskId: node.task.id, askId: ref.ask.id } };
  }
  // The plan node with steps below it is the plan of record (2026-12-24).
  if (ref.node.task.kind === PLAN_KIND) return { list, effect: { kind: "toast", text: ref.node.children.length > 0 ? PLAN_RECORD_HINT : PLAN_NOT_ENTERED } };
  return { list, effect: { kind: "enter", sid: ref.sid, taskId: ref.node.task.id } };
};

const escape: Handler = (list) => {
  if (list.filter !== "") return setFilter(list, "");
  return { list, effect: { kind: "close" } };
};

const dot: Handler = (list, ctx) => {
  const ref = selected(list, ctx);
  const node = ref?.node;
  if (!ref) return { list };
  if (!node || !rowCan(ref).actions) return { list, effect: { kind: "toast", text: NO_VERBS } };
  return { list, effect: { kind: "menu", sid: ref.sid, taskId: node.task.id } };
};

const left: Handler = (list, ctx) => {
  const ref = selected(list, ctx);
  if (!ref || ref.section === "needs") return { list };
  if (ref.node.children.length > 0 && !isFolded(list, ref)) return { list: setFold(list, ref, true) };
  const parent = parentKey(ctx.rows, cursorIndex(list, ctx.rows), ref);
  return parent === undefined ? { list } : { list: cursorKey(list, parent) };
};

const right: Handler = (list, ctx) => {
  const ref = selected(list, ctx);
  if (!ref || ref.section === "needs" || ref.node.children.length === 0 || !isFolded(list, ref)) return { list };
  return { list: setFold(list, ref, false) };
};

const backspace: Handler = (list) => {
  const characters = [...list.filter];
  if (characters.length === 0) return { list };
  return setFilter(list, characters.slice(0, -1).join(""));
};

const clearFilter: Handler = (list) => setFilter(list, "");

const space: Handler = (list) => (list.filter === "" ? { list } : appendFilter(list, " "));

const HANDLERS: Record<string, Handler> = {
  up: (list, ctx) => moveBy(list, ctx, -1),
  down: (list, ctx) => moveBy(list, ctx, 1),
  pageup: (list, ctx) => moveBy(list, ctx, -pageSize(ctx.page)),
  pagedown: (list, ctx) => moveBy(list, ctx, pageSize(ctx.page)),
  home: (list, ctx) => moveTo(list, ctx, 0),
  end: (list, ctx) => moveTo(list, ctx, ctx.rows.length - 1),
  enter,
  escape,
  ".": dot,
  left,
  right,
  backspace,
  "ctrl+u": clearFilter,
  space,
};

/**
 * One key in the Tasks list. `chord` is named as `../composer/keys.ts`
 * names it. "The selected row" is `ctx.rows[cursorIndex(list, ctx.rows)]`;
 * with no rows there is none. A result whose state did not change returns
 * the same `list` object.
 *
 * | Chord | Result |
 * |---|---|
 * | `up`, `down` | The cursor moves one row and stops at the ends (no wrap). The new `cursor` is the `rowKey` of the row it lands on, also when it could not move. No rows: nothing. |
 * | `pageup`, `pagedown` | The same by `max(1, floor(ctx.page))` rows. |
 * | `home`, `end` | The first row, the last row. |
 * | `enter` | No row: nothing. A row under Needs you without a `node`, or whose node is the plan node (`task.kind === PLAN_KIND`): effect `focusAsk { sid, askId }`. A row under Needs you with a node: effect `enter { sid, taskId: node.task.id, askId: ask.id }`. A Running or Done row of the plan node: effect `toast` with `PLAN_NOT_ENTERED`, or with `PLAN_RECORD_HINT` when the node has children (the plan of record). Any other Running or Done row: effect `enter { sid, taskId }` (no `askId` key). |
 * | `escape` | A filter that is not "": the filter becomes "" (no effect). Else effect `close`. |
 * | `.` | A row with a Task that is not the plan node: effect `menu { sid, taskId }`. Any other row: effect `toast` with `NO_VERBS`; no row: nothing. Never typed into the filter. |
 * | `1` to `9` | When the selected row has an Ask (`ref.ask` under Needs you, `ref.node.ask` elsewhere) with an option at that position (1 is `options[0]`): effect `answer { sid, askId, optionId: option.id }`. Else the digit is typed into the filter. |
 * | `left` | A Running or Done row whose node has children and is not folded (the override in `list.folds` under its `rowKey` when there is one, else `node.folded`): `folds[key] = true` and `cursor = key`. Else the cursor moves to the row's parent on screen: the nearest row above it of the same `section` and `sid` whose `node.children` holds a node with this row's Task id; none (a root, or a parent the core listed in the other section): nothing. A row under Needs you: nothing. |
 * | `right` | A Running or Done row whose node has children and is folded (same rule): `folds[key] = false` and `cursor = key`. Else nothing. |
 * | `backspace` | Removes the last character of the filter; nothing on an empty filter. |
 * | `ctrl+u` | The filter becomes "". |
 * | `space` | Appends a blank to a filter that is not empty; nothing on an empty filter. |
 * | any other chord of one character (code point) from " " up, except DEL | Appended to the filter. |
 * | anything else | Nothing. |
 *
 * The filter never grows beyond `FILTER_MAX` characters (code points): a
 * key that would is ignored. `folds` is replaced by a new object when it
 * changes, never mutated. Changing the filter leaves `cursor` alone.
 */
export function listKey(list: TasksListState, chord: string, ctx: ListContext): ListResult {
  const handler = Object.hasOwn(HANDLERS, chord) ? HANDLERS[chord] : undefined;
  if (handler) return handler(list, ctx);
  return isAnswerDigit(chord) ? answerDigit(list, ctx, chord) : typeCharacter(list, chord);
}
