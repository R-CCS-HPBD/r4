/**
 * The navigation store of shell2 (plan UI-D9): view state that is not in
 * the view contract and never enters the conversation (principle 4). Mode
 * changes, toggles and confirmations are toasts.
 *
 * Pure: `applyChord(nav, chord, ctx)` returns the next state and at most
 * one effect for the app to run. The app holds the state in a signal.
 *
 * This lane has the view keys of the skeleton only: Ctrl+O (detail), PgUp /
 * PgDn (scroll) and Enter on an empty composer while the bridge is down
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
}

export const TOAST_MS = 2_000;

export function initialNav(): NavState {
  return { detail: false, scroll: 0, toast: "", toastUntil: 0, notice: "" };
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

export function withToast(nav: NavState, text: string, now: number): NavState {
  return { ...nav, toast: text, toastUntil: now + TOAST_MS };
}

/** The toast to show at `now`; "" when none or when it is over. */
export function toastAt(nav: NavState, now: number): string {
  return nav.toast !== "" && now < nav.toastUntil ? nav.toast : "";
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
  return: enter,
  // Ctrl+T and Ctrl+G are the Tasks region's (tasks/controller.ts, lane UX-S4).
  "ctrl+p": notYet("The palette", "lane UX-S6c"),
  f1: notYet("Help", "lane UX-S6c"),
};

/** The keys the shell reads from the keyboard itself. The composer has the
 * keyboard and hands over the other view keys by name (`onGlobalKey`).
 * Enter is not here: the composer handles every Enter, so the shell must
 * not act on the same key press a second time. */
export const SHELL_KEYS: ReadonlySet<string> = new Set(["pageup", "pagedown"]);

/** One key by its name (`ctrl+o`, `pageup`). */
export function applyChord(nav: NavState, chord: string, ctx: KeyContext): KeyResult {
  const handler = Object.hasOwn(HANDLERS, chord) ? HANDLERS[chord] : undefined;
  return handler ? handler(nav, ctx) : { nav };
}

/** A message was sent or queued: the Thread goes back to its tail. */
export function afterSubmit(nav: NavState): NavState {
  return { ...nav, scroll: 0 };
}
