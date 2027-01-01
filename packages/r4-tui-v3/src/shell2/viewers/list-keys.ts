/**
 * A viewer whose body is a list of rows that fold (2026-12-25: a sub-agent's
 * raw events, the side questions). Pure. The key grammar of every other list
 * of shell2: Up and Down move the focus bar, Enter opens the row or folds
 * it, Right opens, Left folds, `.` is the verb menu (`keys.ts`).
 *
 * A row's place in the body comes from the frame (`ViewerItem`), because
 * only the frame knows the width its text wrapped at.
 */

import type { ViewerItem, ViewerKeyContext, ViewerKeyResult, ViewerList, ViewerState } from "./types";

/** The row the focus bar is on, inside `count` rows. */
export function listCursor(list: ViewerList | undefined, count: number): number {
  return Math.max(0, Math.min(count - 1, list?.cursor ?? 0));
}

/** Is the row `key` open: as the user left it, else as the view starts it. */
export function rowOpen(list: ViewerList | undefined, key: string, start = false): boolean {
  const open = list?.open ?? {};
  return Object.hasOwn(open, key) ? open[key] === true : start;
}

interface Place {
  items: readonly ViewerItem[];
  cursor: number;
  top: number;
  page: number;
  max: number;
}

interface Moved {
  cursor: number;
  top: number;
}

/** The least scroll that has row `cursor` on screen; one taller than the
 * page shows from its first line. The first row keeps the head above it. */
function reveal(place: Place, cursor: number): Moved {
  const item = place.items[cursor] as ViewerItem;
  if (cursor === 0) return { cursor, top: item.end <= place.page ? 0 : Math.min(place.top, item.at) };
  if (item.at < place.top) return { cursor, top: item.at };
  if (item.end > place.top + place.page) return { cursor, top: Math.min(item.at, item.end - place.page) };
  return { cursor, top: place.top };
}

/** The first row whose first line is at or under `top`; the last one else. */
function rowAt(place: Place, top: number): number {
  const at = place.items.findIndex((item) => item.at >= top);
  return at === -1 ? place.items.length - 1 : at;
}

const MOVES: Readonly<Record<string, (place: Place) => Moved>> = {
  // An open row taller than the page scrolls through before the bar leaves it.
  down: (place) => {
    const item = place.items[place.cursor] as ViewerItem;
    const last = place.cursor === place.items.length - 1;
    if (last || item.end > place.top + place.page) return { cursor: place.cursor, top: Math.min(place.max, place.top + 1) };
    return reveal(place, place.cursor + 1);
  },
  up: (place) => {
    const item = place.items[place.cursor] as ViewerItem;
    if (item.at < place.top || place.cursor === 0) return { cursor: place.cursor, top: Math.max(0, place.top - 1) };
    return reveal(place, place.cursor - 1);
  },
  pagedown: (place) => {
    const top = Math.min(place.max, place.top + place.page);
    return { cursor: top === place.max ? place.items.length - 1 : rowAt(place, top), top };
  },
  pageup: (place) => {
    const top = Math.max(0, place.top - place.page);
    return { cursor: top === 0 ? 0 : rowAt(place, top), top };
  },
  home: () => ({ cursor: 0, top: 0 }),
  end: (place) => ({ cursor: place.items.length - 1, top: place.max }),
};

/** What a fold key leaves the row as; undefined: not a fold key. */
const FOLDS: Readonly<Record<string, (open: boolean) => boolean>> = { enter: (open) => !open, right: () => true, left: () => false };

/** One key on a viewer with rows; undefined: the key is not the list's. */
export function listKey(state: ViewerState, chord: string, ctx: ViewerKeyContext): ViewerKeyResult | undefined {
  const items = ctx.items ?? [];
  if (items.length === 0) return undefined;
  const cursor = listCursor(state.list, items.length);
  const open = state.list?.open ?? {};
  if (Object.hasOwn(FOLDS, chord)) {
    const item = items[cursor] as ViewerItem;
    const next = { ...open, [item.key]: (FOLDS[chord] as (open: boolean) => boolean)(item.open) };
    return { state: { ...state, list: { cursor, open: next } }, used: true };
  }
  if (!Object.hasOwn(MOVES, chord)) return undefined;
  const page = Math.max(1, Math.floor(ctx.page));
  const max = Math.max(0, Math.floor(ctx.lines) - page);
  const top = Math.min(max, Math.max(0, ctx.top ?? state.scroll));
  const moved = (MOVES[chord] as (place: Place) => Moved)({ items, cursor, top, page, max });
  return { state: { ...state, scroll: moved.top, follow: false, moved: true, list: { cursor: moved.cursor, open } }, used: true };
}
