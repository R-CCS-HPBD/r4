/**
 * The keys of the Sessions inbox as a pure reducer (task s5-04):
 * `applyInboxKey(state, chord, rows)` returns the next state and at most
 * one effect for the shell to run. Nothing here reads a clock, the
 * keyboard or the bridge.
 *
 * A chord is a name of `composer/keys.ts` `chordOf`: `enter`, `escape`,
 * `up`, `down`, `pageup`, `pagedown`, `home`, `end`, `backspace`, `space`,
 * `ctrl+k`, `f5`, or one typed character (`a`, `A`, `?`, `7`, `é`).
 * `rows` are the rows on screen (`inboxRows` with `state.filter`).
 *
 * ## Rules
 *
 * A closed inbox (`state.open` false) ignores every key: the result is
 * `{ state }` with the same object.
 *
 * A key that changes nothing returns the same `state` object.
 *
 * **Typed text.** A chord of exactly one code point that is not a control
 * character (code point 0x20 or above, and not 0x7f) is typed text; the
 * chord `space` is the text " ". Typed text is added at the end of the
 * text being edited, unless that text already has `INBOX_TEXT_MAX` code
 * points. `backspace` removes the last code point (not half of a surrogate
 * pair); on an empty text it changes nothing.
 *
 * **While a rename is open** (`state.rename !== null`) the text being
 * edited is `state.rename`, and only these keys act:
 *
 * | Chord | Result |
 * |---|---|
 * | typed text, `backspace` | edit `rename` |
 * | `escape` | `rename: null`; no effect |
 * | `enter` | `rename: null`. Effect `{ kind: "rename", id, name }` with the trimmed text and the selected row's id, unless the trimmed text is "", equals the row's title, then no effect; `{ kind: "gone", what: "rename" }` when the row is no longer listed |
 * | any other chord | nothing |
 *
 * **Otherwise** the text being edited is `state.filter`:
 *
 * | Chord | Result |
 * |---|---|
 * | typed text | added to `filter`; a blank typed into an empty filter changes nothing |
 * | `backspace` | edits `filter` |
 * | `up`, `down` | the selection moves one row; it stops at the first and the last row (with `opts.more`, `down` or `pagedown` on the last row answers the effect `{ kind: "more" }`) |
 * | `pageup`, `pagedown` | the same by `INBOX_PAGE` rows |
 * | `home`, `end` | the first row, the last row |
 * | `enter` | closes (`open: false`). Effect `{ kind: "open", id }` for the selected row; `{ kind: "close" }` when that row is `current`. With no row: nothing |
 * | `escape` | a non-empty filter becomes "" (the inbox stays open, no effect); with an empty filter: `open: false`, effect `{ kind: "close" }` |
 * | `INBOX_KEYS.toggle` | `open: false`, effect `{ kind: "close" }` |
 * | `INBOX_KEYS.new` | effect `{ kind: "new" }`; the inbox stays open (the shell closes it when the new session opened, 2026-12-04) |
 * | `INBOX_KEYS.menu` (`.`) on an empty filter | `menu: true` when a row is selected; a `.` typed into a filter is text |
 * | `INBOX_KEYS.project` | `open: false`, effect `{ kind: "project" }` (the shell shows the project list, IC-24) |
 * | `INBOX_KEYS.refresh` | effect `{ kind: "refresh" }`; the state object is the same |
 * | `INBOX_KEYS.rename` | `rename` becomes the selected row's title (at most `INBOX_TEXT_MAX` code points) and `selectedId` its id; with no row: nothing |
 * | any other chord | nothing |
 *
 * **While the verb menu is open** (`state.menu`): a key of
 * `SESSION_VERB_KEYS` closes the menu with the effect `{ kind: "verb",
 * verb, id }` for the row the menu was opened on; `escape` closes the
 * menu; any other chord does nothing. While it asks (`state.confirm`, set
 * by the shell for a verb that cannot be taken back, 2026-12-25): the
 * verb's own key is yes (the effect has `confirmed: true`); `n`, `enter` or
 * `escape` closes the menu. The shell turns the arrows and Enter into the
 * key of the answer they stand on.
 *
 * **The row a menu or a rename was opened on** is the one it acts on. When
 * a refresh took it off the list, a verb key and the rename's `enter`
 * answer the effect `{ kind: "gone" }`: never another row (2026-12-25).
 *
 * **Selection.** The selected row is `selectedRow(state, rows)`: with a
 * menu or a rename open only the row with `selectedId`. A move
 * starts from that row's index and sets `selectedId` to the id of the row
 * it lands on. With no rows a move changes nothing. Every time the inbox
 * closes (`open: false`), `rename` is null; `filter` and `selectedId` are
 * kept until `openInbox`.
 */

import { clip } from "./entry";
import {
  type InboxEffect,
  type InboxKeyResult,
  type InboxRow,
  type InboxState,
  INBOX_KEYS,
  INBOX_PAGE,
  INBOX_TEXT_MAX,
  SESSION_VERB_KEYS,
  type SessionVerb,
} from "./types";

/** A closed inbox: `{ open: false, selectedId: "", filter: "", rename: null }`. */
export function initialInbox(): InboxState {
  return { open: false, selectedId: "", filter: "", rename: null };
}

/** Ctrl+K on the Thread: an open inbox with no filter, no rename and no
 * selection (so the first row, the oldest question, is selected). */
export function openInbox(_previous: InboxState): InboxState {
  return { open: true, selectedId: "", filter: "", rename: null };
}

/** The inbox closed: `open` false and `rename` null; the rest is kept. */
export function closeInbox(state: InboxState): InboxState {
  if (!state.open && state.rename === null && !state.menu) return state;
  return withoutMenu({ ...state, open: false, rename: null });
}

/** The state with the verb menu closed (the key is dropped, not set false). */
function withoutMenu(state: InboxState): InboxState {
  if (!state.menu) return state;
  const { menu: _menu, confirm: _confirm, ...rest } = state;
  return rest;
}

/** The row with `state.selectedId`; the first row when no row has that id;
 * undefined when there are no rows, and when a menu or a rename is open on
 * a row that is gone. */
export function selectedRow(state: InboxState, rows: readonly InboxRow[]): InboxRow | undefined {
  const bound = state.menu === true || state.rename !== null;
  return rows.find((row) => row.id === state.selectedId) ?? (bound ? undefined : rows[0]);
}

/** What the reducer cannot see in the rows. */
export interface InboxKeyOptions {
  /** The list may hold more rows than it shows (IC-20, 2026-12-24): a
   * move down from the last row answers the effect `more`. */
  more?: boolean;
}

/** `no, leave it` (its letter in every other menu too). */
export const CONFIRM_NO = "n";

type Handler = (state: InboxState, rows: readonly InboxRow[], opts: InboxKeyOptions) => InboxKeyResult;
type TextField = "filter" | "rename";

/** The text a chord types, or null when it is a named key or a control. */
function typedText(chord: string): string | null {
  if (chord === "space") return " ";
  const points = [...chord];
  if (points.length !== 1) return null;
  const point = points[0].codePointAt(0) ?? 0;
  return point >= 0x20 && point !== 0x7f ? chord : null;
}

function appendText(state: InboxState, field: TextField, text: string): InboxState {
  const current = state[field] ?? "";
  if ([...current].length >= INBOX_TEXT_MAX) return state;
  return { ...state, [field]: current + text };
}

function backspaceText(state: InboxState, field: TextField): InboxState {
  const current = state[field] ?? "";
  if (current === "") return state;
  return { ...state, [field]: [...current].slice(0, -1).join("") };
}

function selectAt(state: InboxState, rows: readonly InboxRow[], index: number): InboxKeyResult {
  const row = rows[index];
  if (row === undefined || row.id === state.selectedId) return { state };
  return { state: { ...state, selectedId: row.id } };
}

function moveSelection(state: InboxState, rows: readonly InboxRow[], delta: number, opts: InboxKeyOptions = {}): InboxKeyResult {
  const current = selectedRow(state, rows);
  if (current === undefined) return { state };
  const from = rows.indexOf(current);
  if (opts.more && delta > 0 && from === rows.length - 1) return { state, effect: { kind: "more" } };
  const to = Math.max(0, Math.min(rows.length - 1, from + delta));
  return selectAt(state, rows, to);
}

const openSelected: Handler = (state, rows) => {
  const row = selectedRow(state, rows);
  if (row === undefined) return { state };
  const effect: InboxEffect = row.current ? { kind: "close" } : { kind: "open", id: row.id };
  return { state: closeInbox(state), effect };
};

const escapeInbox: Handler = (state) => {
  if (state.filter !== "") return { state: { ...state, filter: "" } };
  return { state: closeInbox(state), effect: { kind: "close" } };
};

const close: Handler = (state) => ({ state: closeInbox(state), effect: { kind: "close" } });
/** The inbox stays open: a refused or failed start leaves the user here. */
const newSession: Handler = (state) => ({ state, effect: { kind: "new" } });

const openMenu: Handler = (state, rows) => {
  const row = selectedRow(state, rows);
  if (row === undefined) return { state };
  return { state: { ...state, selectedId: row.id, menu: true } };
};

/** One key while the `.` menu is open. */
function applyMenuKey(state: InboxState, chord: string, rows: readonly InboxRow[]): InboxKeyResult {
  if (chord === "escape") return { state: withoutMenu(state) };
  const verb = Object.hasOwn(SESSION_VERB_KEYS, chord) ? SESSION_VERB_KEYS[chord] : undefined;
  if (state.confirm !== undefined) return answerQuestion(state, state.confirm, chord, verb, rows);
  return verb === undefined ? { state } : onMenuRow(state, rows, (id) => ({ kind: "verb", verb, id }));
}

/** The menu closes, with an effect on its row when that is still listed. */
function onMenuRow(state: InboxState, rows: readonly InboxRow[], effect: (id: string) => InboxEffect): InboxKeyResult {
  const row = selectedRow(state, rows);
  return { state: withoutMenu(state), effect: row === undefined ? { kind: "gone", what: "menu" } : effect(row.id) };
}

function answerQuestion(state: InboxState, asked: SessionVerb, chord: string, verb: SessionVerb | undefined, rows: readonly InboxRow[]): InboxKeyResult {
  if (chord === CONFIRM_NO || chord === "enter") return { state: withoutMenu(state) };
  if (verb !== asked) return { state };
  return onMenuRow(state, rows, (id) => ({ kind: "verb", verb: asked, id, confirmed: true }));
}
const switchProject: Handler = (state) => ({ state: closeInbox(state), effect: { kind: "project" } });
const refresh: Handler = (state) => ({ state, effect: { kind: "refresh" } });

const startRename: Handler = (state, rows) => {
  const row = selectedRow(state, rows);
  if (row === undefined) return { state };
  return { state: { ...state, selectedId: row.id, rename: clip(row.title, INBOX_TEXT_MAX) } };
};

const HANDLERS: Readonly<Record<string, Handler>> = {
  backspace: (state) => ({ state: backspaceText(state, "filter") }),
  up: (state, rows) => moveSelection(state, rows, -1),
  down: (state, rows, opts) => moveSelection(state, rows, 1, opts),
  pageup: (state, rows) => moveSelection(state, rows, -INBOX_PAGE),
  pagedown: (state, rows, opts) => moveSelection(state, rows, INBOX_PAGE, opts),
  home: (state, rows) => selectAt(state, rows, 0),
  end: (state, rows) => selectAt(state, rows, rows.length - 1),
  enter: openSelected,
  escape: escapeInbox,
  [INBOX_KEYS.toggle]: close,
  [INBOX_KEYS.new]: newSession,
  [INBOX_KEYS.project]: switchProject,
  [INBOX_KEYS.refresh]: refresh,
  [INBOX_KEYS.rename]: startRename,
};

const finishRename: Handler = (state, rows) => {
  const next = { ...state, rename: null };
  const row = selectedRow(state, rows);
  const name = (state.rename ?? "").trim();
  if (name === "" || name === row?.title) return { state: next };
  if (row === undefined) return { state: next, effect: { kind: "gone", what: "rename" } };
  return { state: next, effect: { kind: "rename", id: row.id, name } };
};

const RENAME_HANDLERS: Readonly<Record<string, Handler>> = {
  backspace: (state) => ({ state: backspaceText(state, "rename") }),
  escape: (state) => ({ state: { ...state, rename: null } }),
  enter: finishRename,
};

function typeFilter(state: InboxState, chord: string, rows: readonly InboxRow[]): InboxKeyResult {
  if (chord === INBOX_KEYS.menu && state.filter === "") return openMenu(state, rows, {});
  const text = typedText(chord);
  if (text === null) return { state };
  if (state.filter === "" && text.trim() === "") return { state };
  return { state: appendText(state, "filter", text) };
}

function typeRename(state: InboxState, chord: string): InboxKeyResult {
  const text = typedText(chord);
  if (text === null) return { state };
  return { state: appendText(state, "rename", text) };
}

function applyRenameKey(state: InboxState, chord: string, rows: readonly InboxRow[]): InboxKeyResult {
  const handler = Object.hasOwn(RENAME_HANDLERS, chord) ? RENAME_HANDLERS[chord] : undefined;
  if (handler) return handler(state, rows, {});
  return typeRename(state, chord);
}

/** One key (the rules are at the top of this file). */
export function applyInboxKey(state: InboxState, chord: string, rows: readonly InboxRow[], opts: InboxKeyOptions = {}): InboxKeyResult {
  if (!state.open) return { state };
  if (state.rename !== null) return applyRenameKey(state, chord, rows);
  if (state.menu) return applyMenuKey(state, chord, rows);
  const handler = Object.hasOwn(HANDLERS, chord) ? HANDLERS[chord] : undefined;
  if (handler) return handler(state, rows, opts);
  return typeFilter(state, chord, rows);
}
