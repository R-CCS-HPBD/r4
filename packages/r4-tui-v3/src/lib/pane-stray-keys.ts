/**
 * Keys typed at a focused pane that the pane has no use for (UX review
 * 2026-12-30, tui-classic-persona-09).
 *
 * After Tab into the Work pane a typed "/workflow" produced nothing: no
 * character in the composer, no command list, no notice. A focused pane
 * takes the keyboard, and what it did with a letter it has no verb for was
 * to drop it. Now:
 *  - "/" is addressed to the composer: the keys go back to it (a
 *    full-screen pane closes, the chat is under it) and the command list
 *    opens on "/";
 *  - any other printable key the pane does not use shows one line in the
 *    pane saying where the keys are and which key returns them;
 *  - Enter that ends such a run of stray keys ("infra" + Enter typed at the
 *    Settings pane) is the end of a sentence meant for the message box, not
 *    a choice of the pane's selected row: it does nothing and the line says
 *    so (decision D1's typing-burst rule, applied to panes).
 *
 * Installed as a prepended keypress listener, like the terminal pane's
 * interceptor, so it sees the key before the focused trap swallows it. It
 * only observes a stray letter (it does not stop it): a key the pane does
 * use is never taken away.
 */

import { createSignal } from "solid-js";
import { actions, activeTab, setWorkspace, workspace } from "../stores";
import { keyboardLayerOpen } from "../keymap/store-claims";
import { letterShortcutsBlocked } from "./space-shortcuts";
import { terminalKeysBlocked } from "../terminal/interceptor";
import { paneLayout } from "./pane-layout";
import { termWidth } from "./term-width";
import { PANE_TITLES, paneLeaveKeyLabel, paneYieldsSlash } from "./pane-title";

/** The letters each view's own key handler takes, beside the keymap rows
 *  of its space (routes/<view>.tsx). A view that is not listed is not
 *  watched: Research, Knowledge and the Catalog have typed inputs and
 *  letter maps of their own, and the terminal takes every key. */
const PANE_LOCAL_KEYS: Readonly<Record<string, string>> = {
  work: "rtTvVcxAa",
  infrastructure: "scrl",
  tasks: "ark",
  loop: "c",
  sessions: "",
  codeview: "",
  settings: "",
  dashboard: "",
  logs: "",
};

export interface StrayKeyEvent {
  name?: string;
  sequence?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  super?: boolean;
  hyper?: boolean;
  option?: boolean;
  stopPropagation?(): void;
  preventDefault?(): void;
}

/** A keymap row, as far as this module reads it. */
export interface StrayBinding {
  key: string;
  space?: string;
  claim?: string;
}

const MODIFIERS = ["ctrl", "meta", "super", "hyper", "option"] as const;

function isPrintable(seq: string): boolean {
  return seq.length === 1 && seq.charCodeAt(0) >= 32 && seq.charCodeAt(0) !== 127;
}

/** The printable character of a key press, or "" (modified, named keys). */
export function printableChar(event: StrayKeyEvent): string {
  if (MODIFIERS.some((mod) => Boolean(event[mod]))) return "";
  const seq = event.sequence ?? "";
  if (isPrintable(seq)) return seq;
  const name = event.name ?? "";
  return name.length === 1 ? name : "";
}

/** Is `char` bound for `view`: a row of its space, or a row of no space
 *  and no claim (the Activity log's digits)? */
function boundInKeymap(view: string, char: string, bindings: readonly StrayBinding[]): boolean {
  const lower = char.toLowerCase();
  const names = char === lower ? [lower] : [lower, `shift+${lower}`];
  return bindings.some(
    (b) => names.includes(b.key) && (b.space === view || (b.space === undefined && b.claim === undefined)),
  );
}

export type StrayVerdict = "slash" | "stray" | null;

/** What a key press at the focused pane of `view` is. */
export function strayVerdict(view: string, event: StrayKeyEvent, bindings: readonly StrayBinding[]): StrayVerdict {
  const char = printableChar(event);
  if (char === "") return null;
  if (char === "/") return paneYieldsSlash(view) ? "slash" : null;
  const local = PANE_LOCAL_KEYS[view];
  if (local === undefined) return null;
  if (char === " " || local.includes(char)) return null;
  return boundInKeymap(view, char, bindings) ? null : "stray";
}

/** The line a stray key shows: where the keys are, and the way back.
 *  `enter`: the Enter that ended the stray run was not acted on. `draft`:
 *  the message box holds a draft, so "/" joins it instead of opening the
 *  command list. */
export function strayNoticeText(view: string, sheet: boolean, opts: { enter?: boolean; draft?: boolean } = {}): string {
  const name = PANE_TITLES[view] ?? view;
  const what = opts.enter
    ? `The ${name} pane has the keys: what you typed went nowhere and Enter did nothing.`
    : `The ${name} pane has the keys and does not use that one.`;
  const back = sheet ? "Esc closes it" : `${paneLeaveKeyLabel(view)} returns to the message box`;
  return opts.draft ? `${what} ${back}.` : `${what} ${back}; / opens the command list.`;
}

const NOTICE_MS = 6000;
/** How long after a stray key an Enter still belongs to the same typed
 *  run. */
export const STRAY_ENTER_GUARD_MS = 1000;
const [notice, setNotice] = createSignal<{ view: string; text: string } | null>(null);
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
let lastStray: { view: string; at: number } | null = null;

/** The stray-key line of the pane now shown, or "". It leaves with the
 *  pane's focus. */
export function paneStrayNotice(): string {
  const shown = notice();
  if (!shown || !workspace.paneFocus || workspace.paneView !== shown.view) return "";
  return shown.text;
}

export function clearPaneStrayNotice(): void {
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = undefined;
  lastStray = null;
  setNotice(null);
}

function showNotice(view: string, sheet: boolean, enter: boolean): void {
  clearPaneStrayNotice();
  const draft = (activeTab().chatDraft ?? "") !== "";
  setNotice({ view, text: strayNoticeText(view, sheet, { enter, draft }) });
  // The Enter of a run ends it: a second, deliberate Enter is the pane's.
  lastStray = enter ? null : { view, at: Date.now() };
  noticeTimer = setTimeout(clearPaneStrayNotice, NOTICE_MS);
  (noticeTimer as { unref?: () => void }).unref?.();
}

/** "/" at a focused pane: the keys return to the composer. With an empty
 *  message box the command list opens on "/"; a draft already there gets
 *  the "/" at its end (nothing typed is lost, nothing typed is replaced). */
function yieldToComposer(sheet: boolean): void {
  clearPaneStrayNotice();
  if (sheet) actions.closePane();
  else setWorkspace("paneFocus", false);
  actions.setPendingChatDraft(`${activeTab().chatDraft ?? ""}/`);
}

/** Is the keyboard at the pane itself: focused, with no overlay, question
 *  or typed input of its own holding the keys? */
function paneHoldsPlainKeys(): boolean {
  if (workspace.paneView === null || !workspace.paneFocus) return false;
  // Every overlay that floats above a pane (the terminal's own list).
  if (keyboardLayerOpen() || terminalKeysBlocked() || workspace.paneConfirm != null) return false;
  return !letterShortcutsBlocked();
}

const ENTER_NAMES = new Set(["return", "enter"]);

/** Is this Enter the end of a run of stray keys typed at `view`? */
function endsStrayRun(view: string, event: StrayKeyEvent): boolean {
  if (!ENTER_NAMES.has(event.name ?? "") || MODIFIERS.some((mod) => Boolean(event[mod]))) return false;
  if (lastStray === null || lastStray.view !== view) return false;
  return Date.now() - lastStray.at <= STRAY_ENTER_GUARD_MS;
}

/**
 * Handle a key press. Returns true when the key was taken ("/" handed to
 * the composer, or the Enter of a stray run): the caller stops it there.
 */
export function handlePaneStrayKey(event: StrayKeyEvent, bindings: readonly StrayBinding[]): boolean {
  if (!paneHoldsPlainKeys()) return false;
  const view = workspace.paneView as string;
  const sheet = paneLayout(termWidth()) === "sheet";
  if (endsStrayRun(view, event)) {
    showNotice(view, sheet, true);
    return true;
  }
  const verdict = strayVerdict(view, event, bindings);
  if (verdict === null) return false;
  if (verdict === "slash") {
    yieldToComposer(sheet);
    return true;
  }
  showNotice(view, sheet, false);
  return false;
}

interface KeyInputLike {
  prependListener(event: "keypress", listener: (ev: StrayKeyEvent) => void): void;
}

const installedOn = new WeakSet<object>();

/** Install once per renderer, after the keymap (so it runs before it). */
export function installPaneStrayKeys(
  renderer: { keyInput: KeyInputLike },
  bindings: () => readonly StrayBinding[],
): void {
  if (installedOn.has(renderer.keyInput)) return;
  installedOn.add(renderer.keyInput);
  renderer.keyInput.prependListener("keypress", (ev) => {
    if (!handlePaneStrayKey(ev, bindings())) return;
    ev.stopPropagation?.();
    ev.preventDefault?.();
  });
}
