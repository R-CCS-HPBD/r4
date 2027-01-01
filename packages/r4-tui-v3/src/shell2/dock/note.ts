/**
 * The `note` stage of the focused card: a one-line text input (plan
 * section 2.3: "tab adds a note"; a question with no option is answered
 * here). Pure. Lengths are counted in code points (`[...text].length`).
 */

import { ANSWER_EMPTY_HINT, NOTE_EMPTY_HINT } from "./hint";
import { type Ask, type DockEffect, type DockState, type KeyResult, NOTE_MAX, isShellChord, released } from "./types";

/** The text of a chord that types: the character itself, or one blank. */
function typedText(chord: string): string | null {
  if (chord === "space") return " ";
  return [...chord].length === 1 ? chord : null;
}

/** `note` plus at most the code points that still fit under NOTE_MAX;
 * `state` itself when nothing fits or `text` is empty. */
function appended(state: DockState, text: string): DockState {
  const room = NOTE_MAX - [...state.note].length;
  const added = [...text].slice(0, Math.max(0, room)).join("");
  return added === "" ? state : { ...state, note: state.note + added };
}

/** Backspace: the last code point goes. */
function backspace(state: DockState): DockState {
  const chars = [...state.note];
  return chars.length === 0 ? state : { ...state, note: chars.slice(0, -1).join("") };
}

/** The answer Enter sends: absent keys stay absent. */
function answerEffect(state: DockState, ask: Ask, text: string): DockEffect {
  const effect: DockEffect = { kind: "answer", askId: ask.id };
  if (state.pending !== undefined) effect.optionId = state.pending;
  if (text !== "") effect.note = text;
  return effect;
}

function enter(state: DockState, ask: Ask): KeyResult {
  const text = state.note.trim();
  // 2026-12-30 (finding persona-04): a note with no text sends nothing,
  // and says so. The answer without a note is one Esc and its own key away.
  if (text === "") return { state, used: true, hint: state.pending === undefined ? ANSWER_EMPTY_HINT : NOTE_EMPTY_HINT };
  return { state: released(state), used: true, effect: answerEffect(state, ask, text) };
}

function escape(state: DockState, ask: Ask): KeyResult {
  if (ask.options.length === 0) return { state: { ...state, stage: "confirm" }, used: true };
  return {
    state: { focus: ask.id, stage: "choose", selected: state.selected, note: "", seen: state.seen },
    used: true,
  };
}

type Handler = (state: DockState, ask: Ask) => KeyResult;

const HANDLERS: Readonly<Record<string, Handler>> = {
  enter,
  escape,
  backspace: (state) => ({ state: backspace(state), used: true }),
  "ctrl+u": (state) => ({ state: state.note === "" ? state : { ...state, note: "" }, used: true }),
};

/**
 * One key while a note is typed.
 *
 * Not this function's key, returns `{ state, used: false }` with `state`
 * itself: `state.focus !== ask.id`; `state.stage !== "note"`; a shell
 * chord (`isShellChord(chord)`) other than `ctrl+u`.
 *
 * Every other key is used (`used: true`):
 * - a chord of exactly one code point (`a`, `1`, `?`, `é`): it is appended
 *   to `note`. `space` appends one blank. Nothing is appended when `note`
 *   already has `NOTE_MAX` code points.
 * - `backspace`: the last code point of `note` goes (nothing on "").
 * - `ctrl+u`: `note` becomes "".
 * - `enter`: let `text` be `note.trim()`.
 *   - `text` is "": nothing is sent; `hint` is `NOTE_EMPTY_HINT`
 *     (`ANSWER_EMPTY_HINT` when `pending` is absent). 2026-12-30: an empty
 *     note used to send its option, so Tab, Enter approved a command.
 *   - `pending` is set: `effect` is `{ kind: "answer", askId: ask.id,
 *     optionId: pending, note: text }`; the new state is `released(state)`.
 *   - `pending` is absent and `text` is not "": `effect` is
 *     `{ kind: "answer", askId: ask.id, note: text }` (no `optionId` key);
 *     the new state is `released(state)`.
 * - `escape`: an Ask with options goes back to them: `stage` `choose`,
 *   `note` "", no `pending` key, `focus`, `selected` and `seen` as they
 *   are. An Ask with no option goes to `stage` `confirm`; its `note` stays.
 * - anything else (`up`, `tab`, `left`, …): nothing happens.
 *
 * "Nothing happens" means `{ state, used: true }` with `state` itself.
 */
export function noteKey(state: DockState, ask: Ask, chord: string): KeyResult {
  if (state.focus !== ask.id || state.stage !== "note") return { state, used: false };
  if (chord !== "ctrl+u" && isShellChord(chord)) return { state, used: false };
  const handler = Object.hasOwn(HANDLERS, chord) ? HANDLERS[chord] : undefined;
  if (handler) return handler(state, ask);
  const text = typedText(chord);
  if (text === null) return { state, used: true };
  return { state: appended(state, text), used: true };
}

/**
 * A paste while a note is typed. In the `note` stage the text is appended
 * to `note` as one line: every run of `\r`, `\n` and `\t` becomes one
 * blank, every other control character (U+0000–U+001F, U+007F) is
 * removed, and what would go past `NOTE_MAX` code points is cut off. In
 * any other stage, or when nothing would be appended, the function
 * returns `state` itself.
 */
export function notePaste(state: DockState, text: string): DockState {
  if (state.stage !== "note") return state;
  const clean = text.replace(/[\r\n\t]+/gu, " ").replace(/[\u0000-\u001f\u007f]/gu, "");
  return appended(state, clean);
}
