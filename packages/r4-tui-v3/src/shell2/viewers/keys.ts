/**
 * The keys of an open viewer (lane UX-S6b, task ux-s6b-06; plan section
 * 2.7: no bare-letter verbs, Esc closes). Pure: one key in, the next state
 * out; the controller runs the effect.
 */

import type { ViewerKeyContext, ViewerKeyResult, ViewerState } from "./types";

/**
 * One key while the viewer has the keys.
 *
 * Let `page = Math.max(1, Math.floor(ctx.page))`,
 * `max = Math.max(0, Math.floor(ctx.lines) - page)`, and `top` = `max` when
 * `state.follow`, else `state.scroll` clamped to `[0, max]`.
 *
 * | Chord | Result |
 * |---|---|
 * | `escape` | `{ state: null, used: true }` |
 * | `up` | `scroll: Math.max(0, top - 1)`, `follow: false` |
 * | `pageup` | `scroll: Math.max(0, top - page)`, `follow: false` |
 * | `home` | `scroll: 0`, `follow: false` |
 * | `down` | `scroll: Math.min(max, top + 1)`; `follow` is true when the new scroll equals `max`, else false |
 * | `pagedown` | `scroll: Math.min(max, top + page)`; `follow` as for `down` |
 * | `end` | `scroll: max`, `follow: true` |
 * | `f5` | `{ state, used: true, effect: "reload" }` with `state` the same object |
 * | any other chord | `{ state, used: false }` with `state` the same object |
 *
 * The rows marked with a scroll return `{ state: { ...state, scroll, follow }, used: true }`
 * (a new object, every other field kept). No result has `effect` but `f5`'s.
 */
export function viewerKey(state: ViewerState, chord: string, ctx: ViewerKeyContext): ViewerKeyResult {
  if (chord === "escape") return { state: null, used: true };
  if (chord === "f5") return { state, used: true, effect: "reload" };
  const page = Math.max(1, Math.floor(ctx.page));
  const max = Math.max(0, Math.floor(ctx.lines) - page);
  const top = state.follow ? max : Math.min(max, Math.max(0, state.scroll));
  // Own keys only: a chord such as "constructor" must not reach Object's prototype.
  const move = Object.hasOwn(MOVES, chord) ? MOVES[chord] : undefined;
  if (move === undefined) return { state, used: false };
  const scroll = move(top, page, max);
  const follow = chord === "end" || ((chord === "down" || chord === "pagedown") && scroll === max);
  return { state: { ...state, scroll, follow }, used: true };
}

/** The scroll of a scrolling chord, from the clamped `top`. */
const MOVES: Readonly<Record<string, (top: number, page: number, max: number) => number>> = {
  up: (top) => Math.max(0, top - 1),
  pageup: (top, page) => Math.max(0, top - page),
  home: () => 0,
  down: (top, _page, max) => Math.min(max, top + 1),
  pagedown: (top, page, max) => Math.min(max, top + page),
  end: (_top, _page, max) => max,
};
