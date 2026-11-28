/**
 * Who has the keys (plan section 2.3: "no focus steal"). Pure.
 *
 * `open` is always the open Asks of the session, oldest first
 * (`openAsks(view)` of the core selectors).
 */

import { type Ask, type DockEnv, type DockFace, type DockState, released, startStage } from "./types";

/**
 * The state after the open Asks changed. Call it on every change of the
 * view. Rules, in this order:
 *
 * 1. The focused Ask is no longer in `open` (answered, expired): the focus
 *    is released (`released(state)`).
 * 2. If nothing has the focus now and `env.typing` is false: the first Ask
 *    of `open` whose id is not in `state.seen` and whose `taskId` equals
 *    `env.taskId` (both undefined counts as equal) takes the focus:
 *    `focus` its id, `stage` `startStage(ask)`, `selected` 0, `note` "",
 *    no `pending`.
 * 3. `seen` becomes the ids of `open`, in the order of `open`.
 *
 * So an Ask that arrives while the user types never takes the focus, also
 * not later when the draft is empty again (it is in `seen` by then), and
 * an Ask of another Thread never takes it by itself. When nothing changed
 * (same focus, same `seen` ids in the same order) the function returns
 * `state` itself (`===`).
 */
export function syncDock(state: DockState, open: readonly Ask[], env: DockEnv): DockState {
  const seen = open.map((ask) => ask.id);
  const base = state.focus !== undefined && !open.some((ask) => ask.id === state.focus) ? released(state) : state;
  const next = base.focus === undefined && !env.typing ? (arriving(base, open, env) ?? base) : base;
  if (next === state && sameIds(state.seen, seen)) return state;
  return { ...next, seen };
}

/** The first Ask that may take the focus by itself, if there is one. */
function arriving(state: DockState, open: readonly Ask[], env: DockEnv): DockState | undefined {
  const ask = open.find((one) => !state.seen.includes(one.id) && one.taskId === env.taskId);
  return ask ? focused(ask, state.seen) : undefined;
}

/** A card that takes the keys starts fresh; `seen` is carried over. */
function focused(ask: Ask, seen: readonly string[]): DockState {
  return { focus: ask.id, stage: startStage(ask), selected: 0, note: "", seen };
}

function sameIds(before: readonly string[], after: readonly string[]): boolean {
  return before.length === after.length && before.every((id, index) => id === after[index]);
}

/**
 * Ctrl+G: the next Ask. Rules:
 *
 * - `open` is empty: returns `state` itself.
 * - Nothing has the focus, or the focused id is not in `open`: the oldest
 *   Ask (`open[0]`) takes it.
 * - The focused Ask is `open[i]` and is not the last: `open[i + 1]` takes it.
 * - The focused Ask is the last of `open`: the focus is released
 *   (`released(state)`), so Ctrl+G also gives the keys back to the composer.
 *
 * An Ask that takes the focus starts as in `syncDock`: `stage`
 * `startStage(ask)`, `selected` 0, `note` "", no `pending`. `seen` is not
 * changed.
 */
export function focusNext(state: DockState, open: readonly Ask[]): DockState {
  if (open.length === 0) return state;
  const index = open.findIndex((ask) => ask.id === state.focus);
  const next = open[index + 1];
  return next ? focused(next, state.seen) : released(state);
}

/**
 * Open the card of the Ask `id` (lane UX-S4: Enter on a Needs you row of
 * the Tasks list). `id` not in `open`: returns `state` itself. The Ask
 * already has the focus: `state` itself (the card keeps its stage). Else it
 * takes the focus as in `focusNext`; `seen` is not changed.
 */
export function focusAsk(state: DockState, open: readonly Ask[], id: string): DockState {
  const ask = open.find((one) => one.id === id);
  if (!ask || state.focus === id) return state;
  return focused(ask, state.seen);
}

/**
 * What the dock draws.
 *
 * - `open` is empty: `{ mode: "none", stage: "choose", selected: 0, note: "", more: 0 }`.
 * - `state.focus` is the id of an Ask in `open`: `mode` `card`, `ask` that
 *   Ask, `stage`, `note` and `pending` from the state (`pending` only when
 *   the state has one), `selected` clamped to `0 … options.length - 1` (0
 *   for an Ask with no option), `more` `open.length - 1`.
 * - Otherwise: `mode` `row`, `ask` `open[0]`, `stage` `choose`, `selected`
 *   0, `note` "", no `pending`, `more` `open.length - 1`.
 */
export function dockFace(state: DockState, open: readonly Ask[]): DockFace {
  if (open.length === 0) return { mode: "none", stage: "choose", selected: 0, note: "", more: 0 };
  const ask = open.find((one) => one.id === state.focus);
  if (!ask) return { mode: "row", ask: open[0], stage: "choose", selected: 0, note: "", more: open.length - 1 };
  const selected = Math.min(Math.max(0, state.selected), Math.max(0, ask.options.length - 1));
  const face: DockFace = { mode: "card", ask, stage: state.stage, selected, note: state.note, more: open.length - 1 };
  return state.pending === undefined ? face : { ...face, pending: state.pending };
}
