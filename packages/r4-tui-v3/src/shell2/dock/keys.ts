/**
 * One key on the focused card in its `choose` and `confirm` stages (plan
 * section 2.7: "digits or arrows + Enter; Tab adds a note; Esc asks
 * reject? enter confirms"). Ordinary letters never answer a card. Pure.
 * The `note` stage is `note.ts`.
 *
 * 2026-12-30 (UX review, findings rubric-01, rubric-02, persona-02;
 * decision D1): only the keys the card and its footer name answer. The
 * letters `y`, `a`, `n` no longer do: text meant for the composer approved
 * shell commands. A key that answers nothing gets a hint (`hint.ts`), and
 * a standing grant (`isStanding`) is asked for once more.
 */

import { CONFIRM_HINT, STANDING_NOTE_HINT, chooseHint } from "./hint";
import { type Ask, type DockState, type KeyResult, isShellChord, isStanding, noteAllowed, released, startStage } from "./types";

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
 * - `1` … `9`: choose option number n (index n - 1). No such option: the
 *   hint.
 * - `up`, `down`: `selected` moves by one and stops at the first and at
 *   the last option (no wrap).
 * - `enter`: choose the option at `selected`.
 * - `tab`: when `noteAllowed(ask)` and the option at `selected` is not a
 *   standing grant: `stage` `note`, `pending` the id of that option,
 *   `note` "". On a standing grant: `hint` `STANDING_NOTE_HINT`. Otherwise
 *   the hint.
 * - `escape`: `stage` `confirm`, no `pending` (nothing is sent).
 * - anything else, letters included: the hint.
 *
 * "Choose option o" means, for an option that is not a standing grant:
 * `effect` is `{ kind: "answer", askId: ask.id, optionId: o.id }` (no
 * `note` key) and the new state is `released(state)`. For a standing grant
 * nothing is sent: `stage` `confirm`, `pending` `o.id`, `selected` its
 * index.
 *
 * Stage `confirm`:
 * - `enter`: with `pending`: `effect` `{ kind: "answer", askId: ask.id,
 *   optionId: pending }`; without: `effect` `{ kind: "reject", askId:
 *   ask.id }`. The new state is `released(state)`.
 * - `escape`: `stage` `startStage(ask)`, no `pending`; `selected` and
 *   `note` stay as they are.
 * - anything else: `hint` `CONFIRM_HINT`; the stage stays.
 *
 * "The hint" means `{ state, used: true, hint: chooseHint(ask) }` with
 * `state` itself.
 */
export function cardKey(state: DockState, ask: Ask, chord: string): KeyResult {
  if (state.focus !== ask.id || state.stage === "note" || isShellChord(chord)) {
    return { state, used: false };
  }
  return state.stage === "confirm" ? confirmKey(state, ask, chord) : chooseKey(state, ask, chord);
}

type Handler = (state: DockState, ask: Ask, chord: string) => KeyResult;

function hinted(state: DockState, hint: string): KeyResult {
  return { state, used: true, hint };
}

function sent(state: DockState, ask: Ask, optionId: string): KeyResult {
  return { state: released(state), used: true, effect: { kind: "answer", askId: ask.id, optionId } };
}

function choose(state: DockState, ask: Ask, index: number): KeyResult {
  const option = ask.options[index];
  if (!option) return hinted(state, chooseHint(ask));
  if (isStanding(ask, option.id)) {
    return { state: { ...state, stage: "confirm", pending: option.id, selected: index }, used: true };
  }
  return sent(state, ask, option.id);
}

function move(state: DockState, ask: Ask, delta: number): KeyResult {
  const last = Math.max(0, ask.options.length - 1);
  const selected = Math.min(last, Math.max(0, state.selected + delta));
  return { state: { ...state, selected }, used: true };
}

function note(state: DockState, ask: Ask): KeyResult {
  const option = ask.options[state.selected];
  if (!noteAllowed(ask) || !option) return hinted(state, chooseHint(ask));
  if (isStanding(ask, option.id)) return hinted(state, STANDING_NOTE_HINT);
  return { state: { ...state, stage: "note", pending: option.id, note: "" }, used: true };
}

function withoutPending(state: DockState): DockState {
  const { pending: _pending, ...rest } = state;
  return rest;
}

function confirm(state: DockState): KeyResult {
  return { state: { ...withoutPending(state), stage: "confirm" }, used: true };
}

const CHOOSE: Readonly<Record<string, Handler>> = {
  up: (state, ask) => move(state, ask, -1),
  down: (state, ask) => move(state, ask, 1),
  enter: (state, ask) => choose(state, ask, state.selected),
  tab: note,
  escape: (state) => confirm(state),
};

function chooseKey(state: DockState, ask: Ask, chord: string): KeyResult {
  if (Object.hasOwn(CHOOSE, chord)) return CHOOSE[chord](state, ask, chord);
  if (/^[1-9]$/.test(chord)) return choose(state, ask, Number(chord) - 1);
  return hinted(state, chooseHint(ask));
}

function confirmed(state: DockState, ask: Ask): KeyResult {
  if (state.pending !== undefined) return sent(state, ask, state.pending);
  return { state: released(state), used: true, effect: { kind: "reject", askId: ask.id } };
}

function back(state: DockState, ask: Ask): KeyResult {
  return { state: { ...withoutPending(state), stage: startStage(ask) }, used: true };
}

const CONFIRM: Readonly<Record<string, Handler>> = {
  enter: confirmed,
  escape: back,
};

function confirmKey(state: DockState, ask: Ask, chord: string): KeyResult {
  const handler = Object.hasOwn(CONFIRM, chord) ? CONFIRM[chord] : undefined;
  return handler ? handler(state, ask, chord) : hinted(state, CONFIRM_HINT);
}
