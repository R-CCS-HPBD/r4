/**
 * The keys of an open viewer (lane UX-S6b, task ux-s6b-06; plan section
 * 2.7: no bare-letter verbs, Esc closes). Pure: one key in, the next state
 * out; the controller runs the effect.
 */

import { menuKey, openMenu } from "../menu/model";
import { listKey } from "./list-keys";
import type { MenuState } from "../menu/types";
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
 * | `escape` | `{ state: null, used: true }`; with a `state.back` (the viewer was opened from another by a verb, 2026-12-24) or a `state.origin` (from the Tasks list or a page) `{ state, used: true, effect: "back" }` |
 * | `up` | `scroll: Math.max(0, top - 1)`, `follow: false` |
 * | `pageup` | `scroll: Math.max(0, top - page)`, `follow: false` |
 * | `home` | `scroll: 0`, `follow: false` |
 * | `down` | `scroll: Math.min(max, top + 1)`; `follow` is true when the new scroll equals `max`, else false |
 * | `pagedown` | `scroll: Math.min(max, top + page)`; `follow` as for `down` |
 * | `end` | `scroll: max`, `follow: true` |
 * | `f5` | `{ state, used: true, effect: "reload" }` with `state` the same object |
 * | `enter`, while `ctx.zoomable` | `zoom` flipped (the whole page, or back to the column); scroll and follow kept |
 * | `.`, while `ctx.verbs` has a verb | `menu` opened (`openMenu(ctx.verbsTitle ?? state.target.title, ctx.verbs)`) |
 * | any chord, while `state.menu` is open | `menuKey(state.menu, chord)`: the menu moves or closes (`menu` removed from the state); a chosen verb is `effect: { verb: id }` |
 * | arrows, paging, `enter`, `left`, `right`, while `ctx.items` has a row | the list's (`list-keys.ts`, 2026-12-25): the focus bar moves, the row opens or folds |
 * | any other chord | `{ state, used: false }` with `state` the same object |
 *
 * The rows marked with a scroll return `{ state: { ...state, scroll, follow, moved: true }, used: true }`
 * (a new object, every other field kept); `top` is `ctx.top` when the frame
 * chose the top on screen (2026-12-24). No result has `effect` but `f5`'s
 * and a verb chosen in the menu.
 */
export function viewerKey(state: ViewerState, chord: string, ctx: ViewerKeyContext): ViewerKeyResult {
  if (state.menu) return menuChord(state, state.menu, chord);
  // Own keys only: a chord such as "constructor" must not reach Object's prototype.
  const row = listKey(state, chord, ctx);
  if (row !== undefined) return row;
  const own = Object.hasOwn(OWN, chord) ? OWN[chord]?.(state, ctx) : undefined;
  return own ?? scrollKey(state, chord, ctx);
}

/** A key while the verb menu is open: the menu has every key. Its result
 * closes it, moves the highlight, or names the verb to run. */
function menuChord(state: ViewerState, menu: MenuState, chord: string): ViewerKeyResult {
  const result = menuKey(menu, chord);
  const { menu: _closed, ...rest } = state;
  const next: ViewerState = result.menu === null ? rest : { ...state, menu: result.menu };
  return result.run === undefined ? { state: next, used: true } : { state: next, used: true, effect: { verb: result.run } };
}

type OwnKey = (state: ViewerState, ctx: ViewerKeyContext) => ViewerKeyResult | undefined;

/** The keys that are not a scroll. `undefined`: not the viewer's here. */
const OWN: Readonly<Record<string, OwnKey>> = {
  escape: (state) => (state.back === undefined && state.origin === undefined ? { state: null, used: true } : { state, used: true, effect: "back" }),
  f5: (state) => ({ state, used: true, effect: "reload" }),
  enter: (state, ctx) => (ctx.zoomable === true ? { state: { ...state, zoom: state.zoom !== true }, used: true } : undefined),
  ".": (state, ctx) => {
    const menu = openMenu(ctx.verbsTitle ?? state.target.title, ctx.verbs ?? []);
    return menu === null ? undefined : { state: { ...state, menu }, used: true };
  },
};

function scrollKey(state: ViewerState, chord: string, ctx: ViewerKeyContext): ViewerKeyResult {
  const page = Math.max(1, Math.floor(ctx.page));
  const max = Math.max(0, Math.floor(ctx.lines) - page);
  // 2026-12-24: from the top on screen when the frame chose it (`ctx.top`:
  // a live run's graph keeps its running step in view until a scroll key).
  const top = state.follow ? max : Math.min(max, Math.max(0, ctx.top ?? state.scroll));
  const move = Object.hasOwn(MOVES, chord) ? MOVES[chord] : undefined;
  if (move === undefined) return { state, used: false };
  const scroll = move(top, page, max);
  const follow = chord === "end" || ((chord === "down" || chord === "pagedown") && scroll === max);
  return { state: { ...state, scroll, follow, moved: true }, used: true };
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
