/**
 * The keys of the interactive terminal (audit T1, keys C28; 2026-12-24).
 * Pure: a key and what the shell is doing in, what to do with the key out.
 *
 * The terminal is the one viewer that is not read-only. While it is
 * **typing** every key is the shell's (Ctrl+C, Esc, Tab, the arrows), as in
 * the classic pane, with one way out that cannot be typed by accident:
 * **Ctrl+]** (the escape character of telnet; no shell binds it). The
 * classic pane had no key at all: only a click moved the keys. Ctrl+] again
 * gives the keys back to the shell, so one chord goes both ways. A program
 * that wants Ctrl+] itself (vim's tag jump) gets it from the verb menu
 * (`send ^]`).
 *
 * Not typing, the terminal is a viewer like the others: the arrows and
 * PgUp/PgDn move through the scrollback, `.` opens its verbs, Esc closes it
 * (the shell keeps running; `/term` shows it again).
 */

import { type KeyLike, keyToBytes } from "../../terminal/keys";

/** The chord that passes the keys between the shell and the console. */
export const SHELL_TOGGLE_CHORD = "ctrl+]";
/** What `send ^]` writes. */
export const SHELL_TOGGLE_BYTE = "\x1d";

/** What the shell is doing, as far as a key cares. */
export interface ShellKeyState {
  /** The alternate screen (vim, less): it has no scrollback of ours. */
  alternate: boolean;
  /** DECCKM: the arrows are sent as SS3. */
  applicationCursorKeys: boolean;
  /** Rows on screen: one page of scrollback is one less. */
  rows: number;
}

export type ShellKeyAction =
  /** Ctrl+]: the keys go back to the console. */
  | { kind: "leave" }
  /** Move the view this many rows back into the scrollback (negative: forward). */
  | { kind: "scroll"; rows: number }
  | { kind: "write"; bytes: string }
  /** Not a key of a terminal: the console's layers see it. */
  | { kind: "pass" };

/** A key event as OpenTUI gives it (`name`, the modifiers, the sequence). */
export type ShellKey = Partial<KeyLike> & { name?: string; option?: boolean };

function keyLike(key: ShellKey): KeyLike {
  return {
    name: key.name ?? "",
    ctrl: key.ctrl === true,
    meta: key.meta === true || key.option === true,
    shift: key.shift === true,
    ...(key.sequence === undefined ? {} : { sequence: key.sequence }),
  };
}

function isToggle(key: KeyLike): boolean {
  return key.ctrl && !key.meta && key.name === "]";
}

/** Keys that stay the console's while the shell types, as in the classic
 * pane: help (the footer names `f1 help`) and the mouse switch
 * (Ctrl+Alt+M: without it a user with no mouse reporting could not get it
 * back). */
function isConsoleKey(key: KeyLike): boolean {
  if (key.name === "f1") return !key.ctrl && !key.meta;
  return key.name === "m" && key.ctrl && key.meta;
}

/** Shift+PgUp / Shift+PgDn page the scrollback (the outer terminal's own
 * keys); on the alternate screen they are the program's. */
function pageRows(key: KeyLike, state: ShellKeyState): number {
  if (!key.shift || state.alternate) return 0;
  const page = Math.max(1, state.rows - 1);
  if (key.name === "pageup") return page;
  return key.name === "pagedown" ? -page : 0;
}

/** One key while the shell has the keys. */
export function shellTypingKey(event: ShellKey, state: ShellKeyState): ShellKeyAction {
  const key = keyLike(event);
  if (isToggle(key)) return { kind: "leave" };
  if (isConsoleKey(key)) return { kind: "pass" };
  const rows = pageRows(key, state);
  if (rows !== 0) return { kind: "scroll", rows };
  const bytes = keyToBytes(key, { applicationCursorKeys: state.applicationCursorKeys });
  return bytes === null || bytes === "" ? { kind: "pass" } : { kind: "write", bytes };
}

/** The scrollback moves of the viewer's own keys (not typing), in rows
 * back; `home` and `end` are the two ends. */
const VIEW_MOVES: Readonly<Record<string, (page: number) => number>> = {
  up: () => 1,
  down: () => -1,
  pageup: (page) => page,
  pagedown: (page) => -page,
  home: () => Number.MAX_SAFE_INTEGER,
  end: () => -Number.MAX_SAFE_INTEGER,
};

/** The rows a chord scrolls the view back by while the terminal is not
 * typing; 0 for a chord that does not scroll. */
export function shellViewScroll(chord: string, rows: number): number {
  const move = Object.hasOwn(VIEW_MOVES, chord) ? VIEW_MOVES[chord] : undefined;
  return move === undefined ? 0 : move(Math.max(1, rows - 1));
}

/** `/term`, `/term new`, `/term kill`, `/term share [lines]`, `/term send`. */
export type ShellCommand =
  | { verb: "open" }
  | { verb: "new" }
  | { verb: "kill" }
  | { verb: "send" }
  | { verb: "share"; lines?: number }
  | { verb: "usage"; message: string };

export const TERM_USAGE = "/term takes: new, kill, share [lines]";

function shareCommand(arg: string | undefined): ShellCommand {
  if (arg === undefined) return { verb: "share" };
  const lines = Number(arg);
  return lines >= 1 ? { verb: "share", lines } : { verb: "usage", message: `/term share takes a number of lines, not "${arg}"` };
}

const PLAIN_VERBS: ReadonlySet<string> = new Set(["new", "kill", "send"]);

/** The arguments of a typed `/term` as a command (classic
 * `wave-intercepts.ts` `handleTermIntercept`: bare, new, kill, share). */
export function shellCommand(args: string): ShellCommand {
  const [verb = "", arg] = args.trim().toLowerCase().split(/\s+/u);
  if (verb === "") return { verb: "open" };
  if (verb === "share") return shareCommand(arg);
  return PLAIN_VERBS.has(verb) ? { verb: verb as "new" | "kill" | "send" } : { verb: "usage", message: TERM_USAGE };
}
