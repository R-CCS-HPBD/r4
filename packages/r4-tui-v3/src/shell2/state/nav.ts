/**
 * The navigation store of shell2 (plan UI-D9): view state that is not in
 * the view contract and never enters the conversation (principle 4). Mode
 * changes, toggles and confirmations are toasts.
 *
 * Pure: `applyChord(nav, chord, ctx)` returns the next state and at most
 * one effect for the app to run. The app holds the state in a signal.
 *
 * This lane has the view keys of the skeleton only: Ctrl+O (detail), PgUp /
 * PgDn (scroll), Home / End on an empty draft and Ctrl+Home / Ctrl+End
 * always (top and tail; lane L4 2026-12-04, plan P8), the wheel
 * (`scrollBy`) and Enter on an empty composer while the bridge is down
 * (restart; the composer reports that Enter, `onEnterEmpty`). Esc Esc and
 * Ctrl+C are the composer's (composer-seam.ts). Ctrl+P and F1 are the
 * command layer's (`commands/controller.ts` `globalKey`), which the app
 * asks first: this store had two handlers for them that answered "not in
 * this preview yet" and could never run; they are gone (2026-12-24, chat
 * audit section C item 4, slash audit section E).
 * Ctrl+G is the dock's (lane UX-S3): `app.tsx` hands it to `DockController.next`.
 * Ctrl+K is not here: the shell reads it from the keyboard and opens the
 * Sessions inbox (`state/sessions.ts`, lane UX-S5).
 */

import { AGENT_RESTARTING } from "./status-words";

export interface NavState {
  /** Ctrl+O: every fold and detail open. */
  detail: boolean;
  /** Rows the Thread is scrolled up from its tail. */
  scroll: number;
  toast: string;
  /** The toast shows until this time (epoch ms). */
  toastUntil: number;
  /** A mode warning retained until the composer reports the next key. */
  notice: string;
  /** The toast is an error: it stays until the next key (`afterKey`), not
   * `TOAST_MS` (plan S16, lane L4 2026-12-04). */
  sticky: boolean;
  /** The last `HISTORY_MAX` toasts, oldest first (plan P10, seam I10):
   * `/log` can show what the console said after the toast is gone. */
  history: readonly NoticeEntry[];
  /** Warnings and errors said since `/log` was last opened (2026-12-24,
   * audit G12): the footer counts them (`2 notices`) until it is. */
  unread: number;
}

/** How loud a notice is; `/log` colours a row by it (audit G12, IC-30). */
export type Severity = "info" | "success" | "warning" | "error";

/** One toast as it was shown. */
export interface NoticeEntry {
  /** Epoch ms. */
  at: number;
  text: string;
  /** Given by who said it, else read from the text. Optional, so an entry
   * built without one still types: read it with `entrySeverity`. */
  severity?: Severity;
}

export const TOAST_MS = 2_000;
export const HISTORY_MAX = 50;

export function initialNav(): NavState {
  return { detail: false, scroll: 0, toast: "", toastUntil: 0, notice: "", sticky: false, history: [], unread: 0 };
}

export type Effect = "restart";

/** What a key press needs to know of the rest of the shell. */
export interface KeyContext {
  now: number;
  bridgeDown: boolean;
  /** Rows one PgUp moves. */
  page: number;
  /** The furthest the Thread can scroll up. */
  maxScroll: number;
}

export interface KeyResult {
  nav: NavState;
  effect?: Effect;
}

/** The fields of a key event this store reads (`KeyEvent` of @opentui/core). */
export interface KeyLike {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
}

/** `ctrl+o`, `escape`, `pageup`: the key as the table below names it. */
export function keyId(key: KeyLike): string {
  const name = (key.name ?? "").toLowerCase();
  const mods = [key.ctrl ? "ctrl+" : "", key.meta ? "alt+" : ""].join("");
  return `${mods}${name === "enter" ? "return" : name}`;
}

/** A toast that reports a failure: `✗ …`, `Unknown slash command`, `… failed`.
 * It must not vanish before the user read it (plan S16). */
export function isErrorToast(text: string): boolean {
  return text.startsWith("✗") || text.includes("Unknown slash command") || /\bfailed\b/u.test(text);
}

/** The severity a text says by itself: its first mark, or a failure word.
 * A sink that knows better passes its own (`withToast`'s last argument). */
export function severityOf(text: string): Severity {
  if (isErrorToast(text)) return "error";
  if (text.startsWith("⚠") || text.startsWith("!")) return "warning";
  return text.startsWith("✓") ? "success" : "info";
}

/** The severity of a history row, for the page that colours it. */
export function entrySeverity(entry: NoticeEntry): Severity {
  return entry.severity ?? severityOf(entry.text);
}

/** A notice the user must not miss: it stays until the next key, and it
 * counts as unread until `/log` is opened. */
const LOUD: ReadonlySet<Severity> = new Set<Severity>(["warning", "error"]);

/** `press Ctrl+C again to quit`: true for the two seconds it is on screen
 * and no news after it, so `/log` does not keep it (2026-12-25). */
const PRESS_AGAIN = /^press \S+ (?:again|\d+ more times)\b/u;

function remembered(history: readonly NoticeEntry[], text: string, now: number, severity: Severity): readonly NoticeEntry[] {
  if (text === "" || PRESS_AGAIN.test(text)) return history;
  return [...history, { at: now, text, severity }].slice(-HISTORY_MAX);
}

/** Say `text`. `severity` is the sayer's own word for it (a classic
 * `notify`, a wire notice); without one the text decides. */
export function withToast(nav: NavState, text: string, now: number, severity: Severity = severityOf(text)): NavState {
  const loud = text !== "" && LOUD.has(severity);
  return {
    ...nav,
    toast: text,
    toastUntil: now + TOAST_MS,
    sticky: loud,
    history: remembered(nav.history, text, now, severity),
    unread: nav.unread + (loud ? 1 : 0),
  };
}

/** `/log` was opened: what it lists has been seen. The same object when
 * nothing was unread. */
export function noticesRead(nav: NavState): NavState {
  return nav.unread === 0 ? nav : { ...nav, unread: 0 };
}

/** The footer's word for warnings and errors not looked at yet, with the
 * command that lists them: `/log: 1 notice`, `/log: 3 notices` (UX review
 * 2026-12-30, rubric-14: the count named no way to read them). The core
 * keeps it dim by how it ends. None while the last one is still on screen
 * as a toast (it would say the same thing twice). */
export function noticeExceptions(nav: NavState, toastShown: boolean): string[] {
  const waiting = nav.unread - (toastShown && nav.sticky ? 1 : 0);
  if (waiting <= 0) return [];
  return [`/log: ${waiting === 1 ? "1 notice" : `${waiting} notices`}`];
}

/** The toast to show at `now`; "" when none or when it is over. An error
 * toast (`sticky`) is shown until the next key. */
export function toastAt(nav: NavState, now: number): string {
  if (nav.toast === "") return "";
  return nav.sticky || now < nav.toastUntil ? nav.toast : "";
}

/** The toast `text` is no longer true (`gone`): it goes. Any other toast
 * stays (2026-12-25: `no Ask is waiting` stood beside the card of an Ask
 * that had just come, and took the footer from the card's keys). */
export function withoutToast(nav: NavState, text: string, gone: boolean): NavState {
  return gone && nav.toast === text ? { ...nav, toast: "", sticky: false } : nav;
}

/** A key was pressed: an error toast has been seen and goes. The same
 * object when nothing changes, so a signal does not repaint for nothing. */
export function afterKey(nav: NavState): NavState {
  return nav.sticky ? { ...nav, toast: "", sticky: false } : nav;
}

export function withNotice(nav: NavState, text: string | null): NavState {
  return { ...nav, notice: text ?? "" };
}

type Handler = (nav: NavState, ctx: KeyContext) => KeyResult;

const detail: Handler = (nav, ctx) => {
  const on = !nav.detail;
  return { nav: withToast({ ...nav, detail: on }, on ? "detail on: every fold open" : "detail off", ctx.now) };
};

const pageUp: Handler = (nav, ctx) => ({ nav: { ...nav, scroll: Math.min(ctx.maxScroll, nav.scroll + ctx.page) } });
const pageDown: Handler = (nav, ctx) => ({ nav: { ...nav, scroll: Math.max(0, nav.scroll - ctx.page) } });
/** Home: the top of the Thread (`ctx.maxScroll`); End: back to its tail (plan P8). */
const top: Handler = (nav, ctx) => ({ nav: { ...nav, scroll: Math.max(0, ctx.maxScroll) } });
const tail: Handler = (nav) => ({ nav: nav.scroll === 0 ? nav : { ...nav, scroll: 0 } });

/** Enter on an empty composer starts an agent that stopped again (the
 * footer says so). Enter with a draft is a send: the runtime restarts then. */
const enter: Handler = (nav, ctx) => {
  if (!ctx.bridgeDown) return { nav };
  return { nav: withToast(nav, AGENT_RESTARTING, ctx.now), effect: "restart" };
};

const HANDLERS: Readonly<Record<string, Handler>> = {
  "ctrl+o": detail,
  pageup: pageUp,
  pagedown: pageDown,
  home: top,
  end: tail,
  "ctrl+home": top,
  "ctrl+end": tail,
  return: enter,
  // Ctrl+T and Ctrl+G are the Tasks region's (tasks/controller.ts, lane
  // UX-S4); Ctrl+P and F1 the command layer's. None reaches this table.
};

/** The keys the shell reads from the keyboard itself. The composer has the
 * keyboard and hands over the other view keys by name (`onGlobalKey`).
 * Enter is not here: the composer handles every Enter, so the shell must
 * not act on the same key press a second time. Home and End are the
 * Thread's only while the draft is empty (`EMPTY_DRAFT_KEYS`, plan P8):
 * with text they move the cursor. */
export const SHELL_KEYS: ReadonlySet<string> = new Set(["pageup", "pagedown", "ctrl+home", "ctrl+end"]);
export const EMPTY_DRAFT_KEYS: ReadonlySet<string> = new Set(["home", "end"]);

/** The keys whose handler needs `KeyContext.maxScroll` (it is not free). */
export const NEEDS_MAX_SCROLL: ReadonlySet<string> = new Set(["pageup", "home", "ctrl+home"]);

/** One key by its name (`ctrl+o`, `pageup`). */
export function applyChord(nav: NavState, chord: string, ctx: KeyContext): KeyResult {
  const handler = Object.hasOwn(HANDLERS, chord) ? HANDLERS[chord] : undefined;
  return handler ? handler(nav, ctx) : { nav };
}

/** Rows one notch of the mouse wheel moves the Thread (plan M1). */
export const WHEEL_ROWS = 3;

/** The wheel: `delta` rows up (positive) or down, within `[0, maxScroll]`. */
export function scrollBy(nav: NavState, delta: number, maxScroll: number): NavState {
  const scroll = Math.max(0, Math.min(Math.max(0, maxScroll), nav.scroll + delta));
  return scroll === nav.scroll ? nav : { ...nav, scroll };
}

/** A message was sent or queued: the Thread goes back to its tail. */
export function afterSubmit(nav: NavState): NavState {
  return { ...nav, scroll: 0 };
}
