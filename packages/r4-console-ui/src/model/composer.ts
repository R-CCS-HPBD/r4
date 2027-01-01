/**
 * The composer's behaviour (plan sections 2.5 "Queue" and 2.7): Enter
 * sends, or queues while a turn runs; Shift+Enter is a newline (the
 * browser's own); Up on an empty composer takes back the last queued
 * message, then walks the history; Esc Esc stops the turn; one `/word`
 * is a command of the mount or is not sent; a queued message can be
 * withdrawn or taken back. Pure.
 * Task w1-04.
 */

import { ESC_ESC_MS, HISTORY_MAX, isChord } from "../types";
import type { ComposerEffect, ComposerEnv, ComposerIntent, ComposerKeyResult, ComposerState, KeyPress } from "../types";

function unused(state: ComposerState): ComposerKeyResult {
  return { state, used: false };
}

function withoutBrowsing(state: ComposerState, changes: Partial<ComposerState>): ComposerState {
  const next = { ...state, ...changes };
  delete next.browsing;
  return next;
}

function recordHistory(history: readonly string[], body: string): readonly string[] {
  if (history[history.length - 1] === body) return history;
  return [...history, body].slice(-HISTORY_MAX);
}

/** One word after a slash: `/help`, `/Stop`. A path (`/home/x`) or a
 * sentence (`/help me`) is not one. */
const COMMAND_WORD = /^\/([A-Za-z][A-Za-z0-9-]*)$/;

/** The lower-cased word of `body` when it is one `/word` and the mount has
 * commands; undefined: `body` is a message. */
function commandWord(body: string, commands: readonly string[] | undefined): string | undefined {
  return commands === undefined ? undefined : COMMAND_WORD.exec(body)?.[1]?.toLowerCase();
}

/**
 * What Enter does with `text` now, for the line under the input and the
 * button beside it: `none` when it is blank; with `commands` given and
 * `text` (trimmed) one `/word`: `command` when the lower-cased word is in
 * `commands`, else `no-command`; otherwise `queue` while a turn runs,
 * else `send`. It is what `composerKey` does on Enter.
 */
export function composerIntent(text: string, env: Pick<ComposerEnv, "running" | "commands">): ComposerIntent {
  const body = text.trim();
  if (body === "") return "none";
  const name = commandWord(body, env.commands);
  if (name !== undefined) return env.commands?.includes(name) === true ? "command" : "no-command";
  return env.running ? "queue" : "send";
}

/** Enter on one `/word` when the mount has commands: an exact name runs
 * (the input is emptied); any other is not sent and stays in the input.
 * Never the nearest match. Undefined: the text is a message. */
function commandEnter(state: ComposerState, body: string, env: ComposerEnv): ComposerKeyResult | undefined {
  const name = commandWord(body, env.commands);
  if (name === undefined) return undefined;
  if (env.commands?.includes(name) !== true) return { state, used: true, effect: { kind: "no-command", typed: body } };
  return { state: withoutBrowsing(state, { text: "", draft: "" }), used: true, effect: { kind: "command", name } };
}

function enter(state: ComposerState, env: ComposerEnv): ComposerKeyResult {
  const body = state.text.trim();
  if (body === "") return { state, used: true };
  const command = commandEnter(state, body, env);
  if (command !== undefined) return command;
  const effect: ComposerEffect = env.running ? { kind: "queued", text: body } : { kind: "send", text: body };
  const queued = env.running ? [...state.queued, body] : state.queued;
  const next = withoutBrowsing(state, {
    text: "",
    queued,
    history: recordHistory(state.history, body),
    draft: "",
  });
  return { state: next, used: true, effect };
}

function canTakeBack(state: ComposerState): boolean {
  return state.text === "" && state.browsing === undefined && state.queued.length > 0;
}

function canBrowse(state: ComposerState): boolean {
  return (state.text === "" || state.browsing !== undefined) && state.history.length > 0;
}

function previousHistoryIndex(state: ComposerState): number {
  if (state.browsing === undefined) return state.history.length - 1;
  return Math.max(0, state.browsing - 1);
}

function arrowUp(state: ComposerState): ComposerKeyResult {
  if (canTakeBack(state)) {
    const last = state.queued.length - 1;
    const next = withoutBrowsing(state, {
      text: state.queued[last],
      queued: state.queued.slice(0, last),
    });
    return { state: next, used: true };
  }
  if (!canBrowse(state)) return unused(state);
  const browsing = previousHistoryIndex(state);
  const draft = state.browsing === undefined ? state.text : state.draft;
  return { state: { ...state, browsing, draft, text: state.history[browsing] }, used: true };
}

function arrowDown(state: ComposerState): ComposerKeyResult {
  if (state.browsing === undefined) return unused(state);
  const browsing = state.browsing + 1;
  if (browsing < state.history.length) {
    return { state: { ...state, browsing, text: state.history[browsing] }, used: true };
  }
  return { state: withoutBrowsing(state, { text: state.draft }), used: true };
}

function escape(state: ComposerState, env: ComposerEnv): ComposerKeyResult {
  if (env.running && env.sinceEscapeMs !== undefined && env.sinceEscapeMs < ESC_ESC_MS) {
    return { state, used: true, effect: { kind: "stop" } };
  }
  return unused(state);
}

/** `{ text: "", queued: [], history: [], draft: "" }` (no `browsing` key). */
export function emptyComposer(): ComposerState {
  return { text: "", queued: [], history: [], draft: "" };
}

/** The input's text changed (typing, paste): `text` is the new text and
 * browsing ends (`browsing` key removed). Everything else is kept. */
export function composerInput(state: ComposerState, text: string): ComposerState {
  return withoutBrowsing(state, { text });
}

/**
 * One key in the composer.
 *
 * `isChord(press)` (Ctrl, Alt or Meta): `{ state, used: false }`.
 *
 * - `Enter` with Shift: `{ state, used: false }` (the browser inserts the
 *   newline).
 * - `Enter` without Shift: `body = state.text.trim()`. "" → `{ state,
 *   used: true }`. Otherwise the new state has `text` "", no `browsing`,
 *   `draft` "", and `body` appended to `history` (not when it equals the
 *   last entry; the oldest entries drop so at most HISTORY_MAX remain).
 *   `env.running` false: effect `{ kind: "send", text: body }`.
 *   `env.running` true: `body` is also appended to `queued` and the effect
 *   is `{ kind: "queued", text: body }`.
 *   With `env.commands` given, a `body` that is one `/word` (a slash, a
 *   letter, then letters, digits or `-`; nothing else) is never sent or
 *   queued. Its lower-cased word is in `env.commands`: `text` and `draft`
 *   become "", effect `{ kind: "command", name }`. It is not: `{ state,
 *   used: true, effect: { kind: "no-command", typed: body } }` with
 *   `state` itself, so the text stays in the input. `/home/x` and
 *   `/help me` are messages.
 * - `ArrowUp`:
 *   1. `text` is "", not browsing, `queued` not empty: the LAST queued
 *      message is taken back: it becomes `text` and leaves `queued`.
 *   2. Else, when (`text` is "" or browsing) and `history` is not empty:
 *      browse one step back. Not browsing yet: `draft` = `text`,
 *      `browsing` = last index. Browsing: `browsing` = max(0, browsing − 1).
 *      `text` = `history[browsing]`.
 *   3. Else `{ state, used: false }` (the caret moves in the text).
 *   Cases 1 and 2 are `used: true`.
 * - `ArrowDown` while browsing: `browsing` + 1; past the last entry,
 *   browsing ends and `text` = `draft`. Otherwise `text` =
 *   `history[browsing]`. `used: true`. Not browsing: `{ state, used: false }`.
 * - `Escape`: `env.running` and `env.sinceEscapeMs` defined and less than
 *   ESC_ESC_MS: `{ state, used: true, effect: { kind: "stop" } }`.
 *   Otherwise `{ state, used: false }`.
 * - anything else: `{ state, used: false }`.
 *
 * `{ state, used: false }` returns `state` itself.
 */
export function composerKey(state: ComposerState, press: KeyPress, env: ComposerEnv): ComposerKeyResult {
  if (isChord(press)) return unused(state);
  switch (press.key) {
    case "Enter":
      return press.shift ? unused(state) : enter(state, env);
    case "ArrowUp":
      return arrowUp(state);
    case "ArrowDown":
      return arrowDown(state);
    case "Escape":
      return escape(state, env);
    default:
      return unused(state);
  }
}

/** The turn ended: the OLDEST queued message leaves `queued` and is
 * returned as `text`, to be sent. Nothing queued: `{ state }` with `state`
 * itself and no `text` key. */
export function takeQueued(state: ComposerState): { state: ComposerState; text?: string } {
  if (state.queued.length === 0) return { state };
  return { state: { ...state, queued: state.queued.slice(1) }, text: state.queued[0] };
}

/** The queued message at `index` is withdrawn: it leaves `queued` and is
 * not sent. An index that names none: `state` itself. */
export function removeQueued(state: ComposerState, index: number): ComposerState {
  if (!Number.isInteger(index) || index < 0 || index >= state.queued.length) return state;
  return { ...state, queued: state.queued.filter((_, at) => at !== index) };
}

/** The queued message at `index` is taken back into the input to be
 * edited: it leaves `queued` and becomes `text`. Text already in the input
 * is kept after it, on a new line (nothing typed is lost). Browsing ends.
 * An index that names none: `state` itself. */
export function editQueued(state: ComposerState, index: number): ComposerState {
  const message = removeQueued(state, index) === state ? undefined : state.queued[index];
  if (message === undefined) return state;
  const typed = state.browsing === undefined ? state.text : state.draft;
  const text = typed.trim() === "" ? message : `${message}\n${typed}`;
  return withoutBrowsing(removeQueued(state, index), { text, draft: "" });
}

/** Effects a mount turns into commands; re-exported for its switch. */
export type { ComposerEffect };
