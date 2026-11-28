/**
 * The Ask card's behaviour (plan section 2.7: "digits or arrows + Enter;
 * Tab adds a note; y, a, n remain as aliases only while the card has focus;
 * Esc asks reject? enter confirms"), the same rules as the TUI dock. Pure.
 * Task w1-03.
 */

import type { Ask } from "../core";
import {
  type AskCardState,
  type AskEffect,
  type AskKeyResult,
  type AskStage,
  type Command,
  type KeyPress,
  isChord,
  NOTE_MAX,
} from "../types";

/** `note` for an Ask with no option (it is answered by text), else `choose`. */
export function startStage(ask: Pick<Ask, "options">): AskStage {
  return ask.options.length === 0 ? "note" : "choose";
}

/** Tab may add a note: `ask.allowNote`, or the Ask is an approval or a
 * question. */
export function noteAllowed(ask: Pick<Ask, "kind" | "allowNote">): boolean {
  return ask.allowNote || ask.kind === "approval" || ask.kind === "question";
}

/** `state` itself when it belongs to `ask` (`state.askId === ask.id`);
 * otherwise a fresh state: `{ askId: ask.id, stage: startStage(ask),
 * selected: 0, note: "" }` (no `pending` key). */
export function askCardFor(state: AskCardState | undefined, ask: Ask): AskCardState {
  if (state?.askId === ask.id) return state;
  return { askId: ask.id, stage: startStage(ask), selected: 0, note: "" };
}

/**
 * One key on the card of `ask`.
 *
 * Not the card's key: `{ state, used: false }` with `state` itself, when
 * `state.askId !== ask.id` or `isChord(press)` (Ctrl, Alt or Meta held).
 * Every other key is used (`used: true`), also when it does nothing.
 * "Nothing happens" means `{ state, used: true }` with `state` itself.
 * "Answer with E" means `effect` E and the new state
 * `askCardFor(undefined, ask)` (a fresh card).
 *
 * Stage `choose`:
 * - `1` … `9`: answer with option n (index n − 1):
 *   `{ kind: "answer", askId, optionId }`. No such option: nothing happens.
 * - `ArrowUp`, `ArrowDown`: `selected` moves by one, clamped to the
 *   options (no wrap).
 * - `Enter`: answer with the option at `selected` (none: nothing happens).
 * - `y`, `a`, `n`, only when `ask.kind === "approval"`: answer with the
 *   option whose id is `once`, `always`, `reject`. No such option, or
 *   another kind: nothing happens.
 * - `Tab` without Shift, when `noteAllowed(ask)` and an option is at
 *   `selected`: stage `note`, `pending` that option's id, `note` "".
 *   Every other Tab, Shift+Tab, and Tab in any stage, is NOT the card's
 *   key (`used: false`): the browser moves the focus, so the card is no
 *   keyboard trap (WCAG 2.1.2).
 * - `Escape`: stage `confirm`.
 * - anything else: nothing happens.
 *
 * Stage `note`:
 * - one character (`[...press.key].length === 1`): appended to `note`
 *   while `note` has fewer than NOTE_MAX code points; else nothing happens.
 * - `Backspace`: the last code point of `note` is removed.
 * - `Enter`: with `pending`: answer `{ kind: "answer", askId, optionId:
 *   pending }` plus `note: note.trim()` when that is not "". Without
 *   `pending` (a free answer): `note.trim()` not "": answer
 *   `{ kind: "answer", askId, note: note.trim() }`; "": nothing happens.
 * - `Escape`: when the Ask has options: stage `choose`, `pending` removed,
 *   `note` "", `selected` kept. Without options: stage `confirm`, `note`
 *   kept.
 * - anything else: nothing happens.
 *
 * Stage `confirm`:
 * - `Enter`, `y`: `{ kind: "reject", askId }`, new state a fresh card.
 * - `Escape`, `n`: stage `startStage(ask)`; `selected`, `pending` and
 *   `note` kept.
 * - anything else: nothing happens.
 */
export function askCardKey(state: AskCardState, ask: Ask, press: KeyPress): AskKeyResult {
  if (state.askId !== ask.id || isChord(press)) return { state, used: false };
  if (press.key === "Tab" && !opensNote(state, ask, press)) return { state, used: false };
  if (state.stage === "note") return noteKey(state, ask, press);
  if (state.stage === "confirm") return confirmKey(state, ask, press);
  return chooseKey(state, ask, press);
}

type KeyHandler = (state: AskCardState, ask: Ask, press: KeyPress) => AskKeyResult;

/** A key of the card that changes nothing. */
function nothing(state: AskCardState): AskKeyResult {
  return { state, used: true };
}

function effected(ask: Ask, effect: AskEffect): AskKeyResult {
  return { state: askCardFor(undefined, ask), used: true, effect };
}

function answerOption(state: AskCardState, ask: Ask, index: number): AskKeyResult {
  const option = ask.options[index];
  if (!option) return nothing(state);
  return effected(ask, { kind: "answer", askId: ask.id, optionId: option.id });
}

function move(state: AskCardState, ask: Ask, delta: number): AskKeyResult {
  const last = Math.max(0, ask.options.length - 1);
  const selected = Math.min(last, Math.max(0, state.selected + delta));
  return { state: { ...state, selected }, used: true };
}

const ALIASES: Readonly<Record<string, string>> = { y: "once", a: "always", n: "reject" };

function alias(state: AskCardState, ask: Ask, press: KeyPress): AskKeyResult {
  const optionId = Object.hasOwn(ALIASES, press.key) ? ALIASES[press.key] : undefined;
  if (ask.kind !== "approval" || optionId === undefined) return nothing(state);
  return answerOption(state, ask, ask.options.findIndex((option) => option.id === optionId));
}

/** Tab here opens a note: stage choose, no Shift, a note allowed, an
 * option at `selected`. */
function opensNote(state: AskCardState, ask: Ask, press: KeyPress): boolean {
  if (state.stage !== "choose" || press.shift === true) return false;
  return noteAllowed(ask) && ask.options[state.selected] !== undefined;
}

/** Only reached when `opensNote` holds (askCardKey releases every other
 * Tab). */
function openNote(state: AskCardState, ask: Ask): AskKeyResult {
  const option = ask.options[state.selected];
  if (!option) return { state, used: false };
  return { state: { ...state, stage: "note", pending: option.id, note: "" }, used: true };
}

const CHOOSE: Readonly<Record<string, KeyHandler>> = {
  ArrowUp: (state, ask) => move(state, ask, -1),
  ArrowDown: (state, ask) => move(state, ask, 1),
  Enter: (state, ask) => answerOption(state, ask, state.selected),
  Tab: openNote,
  Escape: (state) => ({ state: { ...state, stage: "confirm" }, used: true }),
};

function chooseKey(state: AskCardState, ask: Ask, press: KeyPress): AskKeyResult {
  const handler = Object.hasOwn(CHOOSE, press.key) ? CHOOSE[press.key] : undefined;
  if (handler) return handler(state, ask, press);
  if (/^[1-9]$/.test(press.key)) return answerOption(state, ask, Number(press.key) - 1);
  return alias(state, ask, press);
}

function backspace(state: AskCardState): AskKeyResult {
  const characters = [...state.note];
  if (characters.length === 0) return nothing(state);
  return { state: { ...state, note: characters.slice(0, -1).join("") }, used: true };
}

function noteAnswer(state: AskCardState, ask: Ask): AskKeyResult {
  const note = state.note.trim();
  if (state.pending === undefined && note === "") return nothing(state);
  const effect: AskEffect = { kind: "answer", askId: ask.id };
  if (state.pending !== undefined) effect.optionId = state.pending;
  if (note !== "") effect.note = note;
  return effected(ask, effect);
}

function noteEscape(state: AskCardState, ask: Ask): AskKeyResult {
  if (ask.options.length === 0) return { state: { ...state, stage: "confirm" }, used: true };
  return {
    state: { askId: state.askId, stage: "choose", selected: state.selected, note: "" },
    used: true,
  };
}

const NOTE: Readonly<Record<string, KeyHandler>> = {
  Backspace: (state) => backspace(state),
  Enter: noteAnswer,
  Escape: noteEscape,
};

function noteKey(state: AskCardState, ask: Ask, press: KeyPress): AskKeyResult {
  const handler = Object.hasOwn(NOTE, press.key) ? NOTE[press.key] : undefined;
  if (handler) return handler(state, ask, press);
  if ([...press.key].length !== 1 || [...state.note].length >= NOTE_MAX) return nothing(state);
  return { state: { ...state, note: state.note + press.key }, used: true };
}

function confirmKey(state: AskCardState, ask: Ask, press: KeyPress): AskKeyResult {
  if (press.key === "Enter" || press.key === "y") {
    return effected(ask, { kind: "reject", askId: ask.id });
  }
  if (press.key === "Escape" || press.key === "n") {
    return { state: { ...state, stage: startStage(ask) }, used: true };
  }
  return nothing(state);
}

/**
 * The command that carries out `effect` for `ask` in session `sid`.
 *
 * answer: `{ kind: "ask.answer", sid, askId: ask.id, askKind: ask.kind }`
 * plus `optionId` and `note` only when the effect has them.
 * reject: `{ kind: "ask.reject", sid, askId: ask.id, askKind: ask.kind }`.
 */
export function askCommand(sid: string, ask: Ask, effect: AskEffect): Command {
  if (effect.kind === "reject") {
    return { kind: "ask.reject", sid, askId: ask.id, askKind: ask.kind };
  }
  return {
    kind: "ask.answer",
    sid,
    askId: ask.id,
    askKind: ask.kind,
    ...(effect.optionId === undefined ? {} : { optionId: effect.optionId }),
    ...(effect.note === undefined ? {} : { note: effect.note }),
  };
}
