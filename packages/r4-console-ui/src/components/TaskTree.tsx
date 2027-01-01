/**
 * The Task tree (plan section 5: the right panel's Activity; section 2.6).
 * Controlled: the mount owns the TaskListState. Task w1-06.
 *
 * DOM, from `items = taskListItems(state, width, { now, focusSid,
 * filter: list.filter, cursor: list.cursor, ascii })`:
 *
 *   <div class="r4-tasks" role="tree" aria-label="Tasks" tabIndex={0} onKeyDown>
 *     <div class="r4-tasks-filter">
 *       <span class="r4-tasks-filter-text">{list.filter || "type to filter"}</span>
 *       only with a filter:
 *       <span class="r4-tasks-filter-hint">Esc clears</span>
 *       <button type="button" class="r4-tasks-clear" aria-label="Clear filter">×</button>
 *     </div>
 *     section item:  <div class="r4-task-section" role="presentation">{item.text}</div>
 *     row item:      <div class="r4-task-row[ r4-needs][ r4-focused]" role="treeitem"
 *                         aria-level={item.depth + 1} aria-selected={item.focused}
 *                         data-key={item.key}>{item.text}</div>
 *     no items:      <div class="r4-task-empty">{text}</div>
 *   </div>
 *
 * `r4-needs` when `item.needsYou`. The empty text is `no tasks`, or
 * `no task matches "<filter trimmed>"` when the filter is not blank.
 *
 * - keydown on the tree: `taskListKey(list, items, keyOf(event))`; when
 *   used, `event.preventDefault()`; when the state object changed,
 *   `onList(newState)`; an effect → `onEffect(effect)` (after `onList`).
 *   A key of an IME composition is ignored. Enter and Space on the clear
 *   button are the button's own (they click it), not the tree's.
 * - The clear button: `onList(clearedFilter())`, and the tree takes the
 *   focus back (the button leaves the DOM with the filter).
 * - A cursor past the last row is drawn on the last row (as `taskListKey`
 *   clamps it), so the focused row is the one Enter acts on.
 * - A click on a row item: `onList({ ...list, cursor: <its row index> })`,
 *   then the effect Enter would give on that row (`ask` or `enter`), if any.
 */

import { type KeyboardEvent, type ReactElement, useRef } from "react";

import type { ViewState } from "../core";
import { clearedFilter, enterEffect, taskListItems, taskListKey } from "../model/tasks";
import { type TaskListEffect, type TaskListItem, type TaskListState, isComposing, keyOf } from "../types";

type RowItem = Extract<TaskListItem, { kind: "row" }>;

/** The row items, in order: what the cursor indexes. */
function rowItems(items: readonly TaskListItem[]): RowItem[] {
  return items.filter((item): item is RowItem => item.kind === "row");
}

function rowClass(row: RowItem): string {
  return `r4-task-row${row.needsYou ? " r4-needs" : ""}${row.focused ? " r4-focused" : ""}`;
}

function emptyText(filter: string): string {
  const trimmed = filter.trim();
  return trimmed === "" ? "no tasks" : `no task matches "${trimmed}"`;
}

export interface TaskTreeProps {
  state: ViewState;
  /** Columns of the panel. */
  width: number;
  /** The clock (epoch ms); the mount ticks it at 1 Hz. */
  now: number;
  focusSid?: string;
  list: TaskListState;
  onList: (list: TaskListState) => void;
  onEffect: (effect: TaskListEffect) => void;
  ascii?: boolean;
}

/** The items with the cursor clamped to the last row, as `taskListKey`
 * clamps it: the row marked focused is the row Enter acts on, also after
 * the list shrank under the cursor (Tasks done, a filter). */
function clampedItems(props: TaskTreeProps): TaskListItem[] {
  const { state, width, now, focusSid, list, ascii } = props;
  const options = { now, focusSid, filter: list.filter, ascii };
  const items = taskListItems(state, width, { ...options, cursor: list.cursor });
  const last = rowItems(items).length - 1;
  if (list.cursor <= last) return items;
  return taskListItems(state, width, { ...options, cursor: last });
}

/** Enter or Space on a button inside the tree clicks that button. */
function isButtonKey(event: KeyboardEvent<HTMLDivElement>): boolean {
  if (event.target === event.currentTarget) return false;
  return event.key === "Enter" || event.key === " ";
}

function FilterLine(props: { filter: string; onClear: () => void }): ReactElement {
  return (
    <div className="r4-tasks-filter">
      <span className="r4-tasks-filter-text">{props.filter || "type to filter"}</span>
      {props.filter === "" ? null : (
        <>
          <span className="r4-tasks-filter-hint">Esc clears</span>
          <button type="button" className="r4-tasks-clear" aria-label="Clear filter" onClick={props.onClear}>
            ×
          </button>
        </>
      )}
    </div>
  );
}

export function TaskTree(props: TaskTreeProps): ReactElement {
  const { list, onList, onEffect } = props;
  const items = clampedItems(props);
  const rows = rowItems(items);
  const tree = useRef<HTMLDivElement>(null);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (isComposing(event.nativeEvent) || isButtonKey(event)) return;
    const result = taskListKey(list, items, keyOf(event));
    if (!result.used) return;
    event.preventDefault();
    if (result.state !== list) onList(result.state);
    if (result.effect) onEffect(result.effect);
  }

  function onClick(row: RowItem): void {
    onList({ ...list, cursor: rows.indexOf(row) });
    const effect = enterEffect(row);
    if (effect) onEffect(effect);
  }

  function onClear(): void {
    onList(clearedFilter());
    tree.current?.focus();
  }

  return (
    <div className="r4-tasks" role="tree" aria-label="Tasks" tabIndex={0} onKeyDown={onKeyDown} ref={tree}>
      <FilterLine filter={list.filter} onClear={onClear} />
      {items.length === 0 ? <div className="r4-task-empty">{emptyText(list.filter)}</div> : null}
      {items.map((item) =>
        item.kind === "section" ? (
          <div key={item.key} className="r4-task-section" role="presentation">
            {item.text}
          </div>
        ) : (
          <div
            key={item.key}
            className={rowClass(item)}
            role="treeitem"
            aria-level={item.depth + 1}
            aria-selected={item.focused}
            data-key={item.key}
            onClick={() => onClick(item)}
          >
            {item.text}
          </div>
        ),
      )}
    </div>
  );
}
