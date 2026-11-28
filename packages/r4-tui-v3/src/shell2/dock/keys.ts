/**
 * One key on the focused card in its `choose` and `confirm` stages (plan
 * section 2.7: "digits or arrows + Enter; Tab adds a note; y, a, n remain
 * as aliases only while the card has focus; Esc asks reject? enter
 * confirms"). Pure. The `note` stage is `note.ts`.
 */

import { type Ask, type DockState, type KeyResult, isShellChord, noteAllowed, released, startStage } from "./types";

/**
 * One key on the card of `ask`.
 *
 * Not this function's key, returns `{ state, used: false }` with `state`
 * itself: `state.focus !== ask.id`; `state.stage === "note"`; a shell
 * chord (`isShellChord(chord)`).
 *
 * Every other key is used (`used: true`), also when it does nothing.
 *
 * Stage `choose`:
 * - `1` … `9`: answer with option number n (index n - 1). No such option:
 *   nothing happens.
 * - `up`, `down`: `selected` moves by one and stops at the first and at
 *   the last option (no wrap).
 * - `enter`: answer with the option at `selected`.
 * - `y`, `a`, `n`: only for `ask.kind === "approval"`: answer with the
 *   option whose id is `once`, `always`, `reject`. No such option, or
 *   another kind: nothing happens.
 * - `tab`: when `noteAllowed(ask)`: `stage` `note`, `pending` the id of
 *   the option at `selected`, `note` "". Otherwise nothing happens.
 * - `escape`: `stage` `confirm` (nothing is sent).
 * - anything else: nothing happens.
 *
 * "Answer with option o" means: `effect` is
 * `{ kind: "answer", askId: ask.id, optionId: o.id }` (no `note` key) and
 * the new state is `released(state)`.
 *
 * Stage `confirm`:
 * - `enter`, `y`: `effect` `{ kind: "reject", askId: ask.id }`, the new
 *   state is `released(state)`.
 * - `escape`, `n`: `stage` `startStage(ask)`; `selected`, `pending` and
 *   `note` stay as they are.
 * - anything else: nothing happens.
 *
 * "Nothing happens" means `{ state, used: true }` with `state` itself.
 */
export function cardKey(state: DockState, ask: Ask, chord: string): KeyResult {
  if (state.focus !== ask.id || state.stage === "note" || isShellChord(chord)) {
    return { state, used: false };
  }
  return state.stage === "confirm" ? confirmKey(state, ask, chord) : chooseKey(state, ask, chord);
}

type Handler = (state: DockState, ask: Ask, chord: string) => KeyResult;

const ALIASES: Readonly<Record<string, string>> = { y: "once", a: "always", n: "reject" };

function unused(state: DockState): KeyResult {
  return { state, used: true };
}

function answer(state: DockState, ask: Ask, index: number): KeyResult {
  const option = ask.options[index];
  if (!option) return unused(state);
  return {
    state: released(state),
    used: true,
    effect: { kind: "answer", askId: ask.id, optionId: option.id },
  };
}

function digit(state: DockState, ask: Ask, chord: string): KeyResult {
  return /^[1-9]$/.test(chord) ? answer(state, ask, Number(chord) - 1) : unused(state);
}

function move(state: DockState, ask: Ask, delta: number): KeyResult {
  const last = Math.max(0, ask.options.length - 1);
  const selected = Math.min(last, Math.max(0, state.selected + delta));
  return { state: { ...state, selected }, used: true };
}

function alias(state: DockState, ask: Ask, chord: string): KeyResult {
  if (ask.kind !== "approval") return unused(state);
  const id = Object.hasOwn(ALIASES, chord) ? ALIASES[chord] : undefined;
  if (id === undefined) return unused(state);
  return answer(state, ask, ask.options.findIndex((option) => option.id === id));
}

function note(state: DockState, ask: Ask): KeyResult {
  const option = ask.options[state.selected];
  if (!noteAllowed(ask) || !option) return unused(state);
  return { state: { ...state, stage: "note", pending: option.id, note: "" }, used: true };
}

function confirm(state: DockState): KeyResult {
  return { state: { ...state, stage: "confirm" }, used: true };
}

const CHOOSE: Readonly<Record<string, Handler>> = {
  up: (state, ask) => move(state, ask, -1),
  down: (state, ask) => move(state, ask, 1),
  enter: (state, ask) => answer(state, ask, state.selected),
  tab: note,
  escape: (state) => confirm(state),
};

function chooseKey(state: DockState, ask: Ask, chord: string): KeyResult {
  if (Object.hasOwn(CHOOSE, chord)) return CHOOSE[chord](state, ask, chord);
  if (/^[1-9]$/.test(chord)) return digit(state, ask, chord);
  return alias(state, ask, chord);
}

function reject(state: DockState, ask: Ask): KeyResult {
  return { state: released(state), used: true, effect: { kind: "reject", askId: ask.id } };
}

function back(state: DockState, ask: Ask): KeyResult {
  return { state: { ...state, stage: startStage(ask) }, used: true };
}

const CONFIRM: Readonly<Record<string, Handler>> = {
  enter: reject,
  y: reject,
  escape: back,
  n: back,
};

function confirmKey(state: DockState, ask: Ask, chord: string): KeyResult {
  const handler = Object.hasOwn(CONFIRM, chord) ? CONFIRM[chord] : undefined;
  return handler ? handler(state, ask, chord) : unused(state);
}
