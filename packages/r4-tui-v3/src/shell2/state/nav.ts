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
 * (restart; the composer reports that Enter, `onEnterEmpty`). The keys of the later
 * lanes answer with a toast that says so, because the idle screen already
 * names them. Esc Esc and Ctrl+C are the composer's (composer-seam.ts).
 * Ctrl+G is the dock's (lane UX-S3): `app.tsx` hands it to `DockController.next`.
 * Ctrl+K is not here: the shell reads it from the keyboard and opens the
 * Sessions inbox (`state/sessions.ts`, lane UX-S5).
 */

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
}

/** One toast as it was shown. */
export interface NoticeEntry {
  /** Epoch ms. */
  at: number;
  text: string;
}

export const TOAST_MS = 2_000;
export const HISTORY_MAX = 50;

export function initialNav(): NavState {
  return { detail: false, scroll: 0, toast: "", toastUntil: 0, notice: "", sticky: false, history: [] };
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

function remembered(history: readonly NoticeEntry[], text: string, now: number): readonly NoticeEntry[] {
  if (text === "") return history;
  return [...history, { at: now, text }].slice(-HISTORY_MAX);
}

export function withToast(nav: NavState, text: string, now: number): NavState {
  return { ...nav, toast: text, toastUntil: now + TOAST_MS, sticky: isErrorToast(text), history: remembered(nav.history, text, now) };
}

/** The toast to show at `now`; "" when none or when it is over. An error
 * toast (`sticky`) is shown until the next key. */
export function toastAt(nav: NavState, now: number): string {
  if (nav.toast === "") return "";
  return nav.sticky || now < nav.toastUntil ? nav.toast : "";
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

/** Enter on an empty composer restarts a bridge that is down (the error
 * row says so). Enter with a draft is a send: the runtime restarts then. */
const enter: Handler = (nav, ctx) => {
  if (!ctx.bridgeDown) return { nav };
  return { nav: withToast(nav, "restarting the bridge", ctx.now), effect: "restart" };
};

function notYet(what: string, lane: string): Handler {
  return (nav, ctx) => ({ nav: withToast(nav, `${what} is not in this preview yet (${lane})`, ctx.now) });
}

const HANDLERS: Readonly<Record<string, Handler>> = {
  "ctrl+o": detail,
  pageup: pageUp,
  pagedown: pageDown,
  home: top,
  end: tail,
  "ctrl+home": top,
  "ctrl+end": tail,
  return: enter,
  // Ctrl+T and Ctrl+G are the Tasks region's (tasks/controller.ts, lane UX-S4).
  "ctrl+p": notYet("The palette", "lane UX-S6c"),
  f1: notYet("Help", "lane UX-S6c"),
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
