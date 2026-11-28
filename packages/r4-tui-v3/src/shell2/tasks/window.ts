/**
 * The window of the Tasks list (plan section 2.6: nothing is capped, the
 * list is virtualised): which lines of a long list are on screen. Pure.
 *
 * A list is drawn as lines: for each section that has rows, in the order
 * Needs you, Running, Done, one title line and then one line per row. A list
 * with no row at all is one line (`no tasks`).
 */

import type { TaskRowRef, TaskSections } from "../../../../r4-console-core/src/tasks/index";

/** The sections in display order; a section with no rows has no title. */
function sectionLists(sections: TaskSections): readonly (readonly TaskRowRef[])[] {
  return [sections.needs, sections.running, sections.done];
}

/** Cut `value` to the integer range 0 … `max`. */
function clamp(value: number, max: number): number {
  return Math.min(Math.max(value, 0), max);
}

/**
 * The first line to show so that line `cursor` is visible in `room` lines,
 * moving the window as little as possible from `prev`.
 *
 * - `room` below 1 counts as 1; `total` below 0 counts as 0; fractions are
 *   floored.
 * - The result is always an integer between 0 and `max(0, total - room)`.
 *   "Clamped" below means cut to that range.
 * - `cursor` below 0 (no cursor): `prev`, clamped.
 * - Otherwise let `from` be `prev`, clamped. `cursor` above
 *   `from + room - 1`: `cursor - room + 1`, clamped. `cursor` below `from`:
 *   `cursor`, clamped. Else `from`.
 */
export function windowStart(prev: number, cursor: number, total: number, room: number): number {
  const lines = Math.max(1, Math.floor(room));
  const last = Math.max(0, Math.floor(total) - lines);
  const from = clamp(Math.floor(prev), last);
  const at = Math.floor(cursor);
  if (at < 0) return from;
  if (at > from + lines - 1) return clamp(at - lines + 1, last);
  if (at < from) return clamp(at, last);
  return from;
}

/** `room` items of `items` from index `start`: fewer at the end of the
 * list, none when `room` is below 1. `start` below 0 counts as 0; fractions
 * are floored. Never changes `items`. */
export function windowSlice<T>(items: readonly T[], start: number, room: number): T[] {
  const count = Math.floor(room);
  if (count < 1) return [];
  const from = Math.max(0, Math.floor(start));
  return items.slice(from, from + count);
}

/** How many lines the list has: one title per section that has rows, plus
 * every row; 1 when no section has a row (the `no tasks` line). */
export function listLineCount(sections: TaskSections): number {
  const lines = sectionLists(sections).reduce((sum, rows) => sum + (rows.length > 0 ? rows.length + 1 : 0), 0);
  return lines === 0 ? 1 : lines;
}

/** The line of row `index` of `sectionRows(sections)`: its index plus one
 * title for its own section and one for each section with rows before it.
 * -1 when `index` is below 0, not an integer, or not a row of the list. */
export function rowLine(sections: TaskSections, index: number): number {
  if (!Number.isInteger(index) || index < 0) return -1;
  let line = 0;
  let row = 0;
  for (const rows of sectionLists(sections)) {
    if (rows.length === 0) continue;
    if (index < row + rows.length) return line + 1 + (index - row);
    line += rows.length + 1;
    row += rows.length;
  }
  return -1;
}
