/**
 * The generic picker's keys as a pure reducer (task ux-s6a-01): one list
 * for Library, Compute, "run workflow", Settings and the model list
 * (plan section 4: `list-overlay.tsx` is replaced by one generic picker).
 * Nothing here reads a clock, the keyboard or the bridge.
 *
 * A chord is a name of `composer/keys.ts` `chordOf`: `enter`, `escape`,
 * `up`, `down`, `pageup`, `pagedown`, `home`, `end`, `backspace`, `space`,
 * `f5`, `ctrl+u`, or one typed character (`a`, `A`, `?`, `7`, `é`).
 *
 * ## Matching (`pickerMatches`, `pickerRows`)
 *
 * The filter is split on white space into words (empty words dropped). An
 * item matches when every word, lower-cased, occurs in the lower-cased
 * text `${item.title} ${item.detail} ${item.group}`. An empty filter (or
 * one of blanks only) matches every item. `pickerRows(items, filter)`
 * keeps the matching items in the order given.
 *
 * ## Selection (`selectedItem`)
 *
 * `selectedItem(state, rows)` is the row whose id is `state.selectedId`,
 * else the row whose title is the whole filter (2026-12-25: `mode` in
 * Settings picked `Model`), else the first row that is not a `lead` row,
 * else the first row, else `undefined` (no rows).
 *
 * ## Keys (`applyPickerKey(state, chord, items)`)
 *
 * `items` are ALL the page's items; the rows on screen are
 * `pickerRows(items, state.filter)`. A key that changes nothing returns the
 * same `state` object (and no effect).
 *
 * **Typed text.** A chord of exactly one code point that is not a control
 * character (code point 0x20 or above, and not 0x7f) is typed text; the
 * chord `space` is the text " ". Typed text is added at the end of
 * `filter`, unless `filter` already has `PICKER_TEXT_MAX` code points or the
 * text is a blank and `filter` is "". Typing sets `selectedId` to "" (the
 * first row of the new filter is selected).
 *
 * | Chord | Result |
 * |---|---|
 * | typed text | as above |
 * | `backspace` | the last code point of `filter` removed (never half a surrogate pair), `selectedId` "". On an empty filter: nothing |
 * | `ctrl+u` (`PICKER_KEYS.clear`) | `filter` "", `selectedId` ""; nothing when `filter` is already "" |
 * | `up`, `down` | the selection moves one row; it stops at the first and the last row |
 * | `pageup`, `pagedown` | the same by `PICKER_PAGE` rows |
 * | `home`, `end` | the first row, the last row |
 * | `enter` | effect `{ kind: "choose", id }` of the selected row; state unchanged. No row: nothing |
 * | `escape` | a non-empty filter becomes "" (and `selectedId` ""), no effect; with an empty filter: effect `{ kind: "close" }`, state unchanged |
 * | `f5` (`PICKER_KEYS.refresh`) | effect `{ kind: "refresh" }`, state unchanged |
 * | any other chord | nothing |
 *
 * A move starts from the index of `selectedItem` in the rows and sets
 * `selectedId` to the id of the row it lands on. With no rows a move
 * changes nothing. A move that lands on the row already selected returns
 * the same state object.
 */

import { PICKER_KEYS, PICKER_PAGE, PICKER_TEXT_MAX, type PickerItem, type PickerKeyResult, type PickerState } from "./types";

/** The filter's words, lower-cased, empty ones dropped. */
function filterWords(filter: string): string[] {
  return filter
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "");
}

/** The text a row is matched against: never `right`, never `id`. */
function matchText(item: PickerItem): string {
  return `${item.title} ${item.detail} ${item.group}`.toLowerCase();
}

/** The text of a chord, or "" when the chord is not typed text. */
function typedText(chord: string): string {
  if (chord === "space") return " ";
  const points = [...chord];
  if (points.length !== 1) return "";
  const code = points[0]?.codePointAt(0) ?? 0;
  return code < 0x20 || code === 0x7f ? "" : chord;
}

/** `filter` plus `text`, or `state` itself when nothing may change. */
function typedState(state: PickerState, text: string): PickerState {
  if (text === "") return state;
  if ([...state.filter].length >= PICKER_TEXT_MAX) return state;
  if (text.trim() === "" && state.filter === "") return state;
  return { filter: state.filter + text, selectedId: "" };
}

/** The row deltas of the moves; `home` and `end` are the two ends. */
const MOVES: Readonly<Record<string, number>> = {
  up: -1,
  down: 1,
  pageup: -PICKER_PAGE,
  pagedown: PICKER_PAGE,
  home: -Infinity,
  end: Infinity,
};

/** A move on the filtered rows, clamped at both ends. */
function movedState(state: PickerState, delta: number, rows: readonly PickerItem[]): PickerState {
  const current = selectedItem(state, rows);
  if (current === undefined) return state;
  const from = rows.indexOf(current);
  const to = Math.min(rows.length - 1, Math.max(0, from + delta));
  const id = rows[to]?.id ?? "";
  return id === state.selectedId ? state : { ...state, selectedId: id };
}

export function initialPicker(): PickerState {
  return { filter: "", selectedId: "" };
}

/** Does `item` match `filter`? See "Matching" above. */
export function pickerMatches(item: PickerItem, filter: string): boolean {
  const text = matchText(item);
  return filterWords(filter).every((word) => text.includes(word));
}

/** The items shown for `filter`, in the order given. */
export function pickerRows(items: readonly PickerItem[], filter: string): PickerItem[] {
  return items.filter((item) => pickerMatches(item, filter));
}

/** The selected row of `rows` (already filtered), or undefined. With none
 * selected it is the first of the page's things: a `lead` row only when
 * there is nothing else. */
export function selectedItem(state: PickerState, rows: readonly PickerItem[]): PickerItem | undefined {
  const picked = rows.find((row) => row.id === state.selectedId);
  if (picked !== undefined) return picked;
  const whole = state.filter.trim().toLowerCase();
  return rows.find((row) => row.title.trim().toLowerCase() === whole) ?? rows.find((row) => row.lead !== true) ?? rows[0];
}

/** `state` after the page's rows were read again: when the row it was on is
 * gone (a stopped endpoint), the row now in its place, not the first one of
 * the page (2026-12-25). */
export function keepPlace(state: PickerState, before: readonly PickerItem[], after: readonly PickerItem[]): PickerState {
  const at = pickerRows(before, state.filter).findIndex((row) => row.id === state.selectedId);
  const rows = pickerRows(after, state.filter);
  if (at < 0 || rows.length === 0 || rows.some((row) => row.id === state.selectedId)) return state;
  return { ...state, selectedId: rows[Math.min(at, rows.length - 1)]?.id ?? "" };
}

/** One key. See "Keys" above. */
export function applyPickerKey(state: PickerState, chord: string, items: readonly PickerItem[]): PickerKeyResult {
  const rows = pickerRows(items, state.filter);
  const typed = typedState(state, typedText(chord));
  if (typed !== state) return { state: typed };
  const edited = editedState(state, chord);
  if (edited !== state) return { state: edited };
  const effect = keyEffect(state, chord, rows);
  if (effect !== undefined) return { state, effect };
  const delta = Object.hasOwn(MOVES, chord) ? MOVES[chord] : undefined;
  return delta === undefined ? { state } : { state: movedState(state, delta, rows) };
}

/** The filter edits (`backspace`, `ctrl+u`, `escape` on a filter): the new
 * state, or `state` itself when the chord edits nothing. */
function editedState(state: PickerState, chord: string): PickerState {
  if (state.filter === "") return state;
  if (chord === "backspace") return { filter: [...state.filter].slice(0, -1).join(""), selectedId: "" };
  if (chord === PICKER_KEYS.clear || chord === "escape") return { filter: "", selectedId: "" };
  return state;
}

/** The effect of a chord (`escape` on an empty filter, `f5`, `enter`), or
 * undefined when the chord asks for none. */
function keyEffect(state: PickerState, chord: string, rows: readonly PickerItem[]): PickerKeyResult["effect"] {
  if (chord === "escape") return { kind: "close" };
  if (chord === PICKER_KEYS.refresh) return { kind: "refresh" };
  if (chord !== "enter") return undefined;
  const row = selectedItem(state, rows);
  return row === undefined ? undefined : { kind: "choose", id: row.id };
}
