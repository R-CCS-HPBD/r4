/**
 * One pending confirmation for a destructive or costly pane action (UX
 * review 2026-12-30, decision D5): stop, cancel, archive and "start a run"
 * ask once, name the object in full and say what will happen.
 *
 * A pane verb ARMS a confirmation instead of acting. While one is armed the
 * next key answers it and reaches nothing else: `y` runs the action, any
 * other key keeps things as they were and says so. The question is shown
 * where the action was started (the pane's feedback rows, PaneFeedback) and
 * as one transcript notice that the outcome later replaces.
 *
 * The key path is `installConfirmKeyInterceptor`: a prepended keypress
 * listener (it runs before the keymap and the focused input, like the
 * terminal pane's interceptor), so no binding can act on the answer.
 *
 * The question and the keyboard are in the same place (decision D1: a
 * question is never answered by text meant for the composer). Each
 * confirmation has an OWNER, the pane or overlay that shows it, and a key
 * is an answer only while that owner holds the keys. Arming from a place
 * that does not (the command palette, a mouse control, an unfocused pane)
 * opens and focuses the owning pane, and for a moment after that move no
 * key is an answer (the end of a typing burst). When the owner loses the keys (a click
 * into the composer, the pane closed, an overlay opened above it) the
 * confirmation lapses: it says the object was kept and the key that follows
 * goes where the keyboard is.
 *
 * A sentence is not an answer either (the burst rule of lib/card-guard.ts).
 * A character that continues a typing burst is text: it goes to the
 * message draft, the question stays and says so. A sentence typed at a
 * question that was armed from elsewhere, after the guard, is answered by
 * its first key only: the characters that follow at typing speed are text
 * too (the first one with them), so "okay yes" neither stops anything nor
 * runs the pane's `s`, `c` or `t` on the way.
 */

import { createEffect } from "solid-js";
import { actions, activeTab, setWorkspace, workspace } from "../stores";
import { noteTextKey, typingBurst } from "./card-guard";

/** The panes that show a confirmation (components/pane-feedback.tsx). */
export type FeedbackPane = "infrastructure" | "sessions" | "work";
const FEEDBACK_PANES: readonly string[] = ["infrastructure", "sessions", "work"];

/** An overlay that shows its own confirmation in its footer. */
export type OverlayOwner = "overlay:workflow" | "overlay:team" | "overlay:exec";
export type ConfirmOwner = `pane:${FeedbackPane}` | OverlayOwner;

export interface ConfirmRequest {
  /** Stable key of the action ("stop-endpoint:fx-ep-1"): its transcript
   * notice is replaced in place from question to outcome. */
  key: string;
  /** What is asked, naming the object in full ("Stop endpoint X (id)?"). */
  question: string;
  /** What will happen, one sentence. */
  effect: string;
  /** What `y` does ("stop it"). */
  yes: string;
  /** What any other key does ("keep it serving"). */
  no: string;
  /** Said when the answer is not `y` ("Endpoint X (id) was not stopped."). */
  kept: string;
  /** The pane that shows the question when it is armed from a place that
   * shows none (the palette, a button of another pane). */
  home: FeedbackPane;
  run: () => void | Promise<unknown>;
}

export interface ArmedConfirm extends ConfirmRequest {
  /** Where the question is shown and answered; it lapses when that place
   * no longer holds the keys. */
  owner: ConfirmOwner;
  /** Keys before this time (ms) are not answers: arming moved the keys to
   * the owner, and what was being typed just before must not answer. 0
   * when the owner already held the keys. */
  guardUntil: number;
  /** Shown after the question once typed text was kept instead of taken
   * as an answer. */
  hint?: string;
}

/** Said after the question when typing was kept as text. */
export const TYPING_HINT = "Typing is not an answer: it went to your message. Pause, then press y or another key.";
/** Said after "… was not stopped." when a sentence went on after it. */
export const TYPED_ON_HINT = "The rest of what you typed is in your message.";

/** How long after the keys were moved to the question a key is not an
 * answer (decision D1: about 600 ms). */
export const CONFIRM_GUARD_MS = 600;

/** The store holds the pending confirmation (a workspace reset drops it).
 * Null first: the store merges an object into the one it holds. */
function setArmed(next: ArmedConfirm | null): void {
  setWorkspace("paneConfirm", null);
  if (next) setWorkspace("paneConfirm", next);
}

/** The transcript notice key of an action (question → progress → outcome). */
export function actionNoticeKey(key: string): string {
  return `pane-action:${key}`;
}

/** The whole question as shown: what, the effect, and both answers. */
export function confirmText(request: ConfirmRequest & { hint?: string }): string {
  const asked = `${request.question} ${request.effect} [y] ${request.yes} · any other key: ${request.no}`;
  return request.hint ? `${asked}. ${request.hint}` : asked;
}

/** Say `text` where the action was started and in the transcript (one
 * notice per action key, replaced in place). */
export function sayAction(key: string, text: string): void {
  actions.setSpaceFeedback(text);
  actions.upsertSystemNotice(actionNoticeKey(key), text);
}

/** The confirmation waiting for an answer, if any (reactive). */
export function pendingConfirm(): ArmedConfirm | null {
  return workspace.paneConfirm;
}

/** The pending confirmation when `owner` shows it, else null (reactive). */
export function pendingConfirmOf(owner: ConfirmOwner): ArmedConfirm | null {
  const pending = workspace.paneConfirm;
  return pending && pending.owner === owner ? pending : null;
}

/** The pending confirmation when a pane shows it, else null (reactive). */
export function pendingPaneConfirm(): ArmedConfirm | null {
  const pending = workspace.paneConfirm;
  return pending && pending.owner.startsWith("pane:") ? pending : null;
}

/** Give the keys to the pane that will show the question: the pane on
 * screen when it is one that shows questions, else the request's home pane
 * (opened). Returns that pane. */
function focusOwningPane(home: FeedbackPane): FeedbackPane {
  const current = workspace.paneView;
  const pane = current && FEEDBACK_PANES.includes(current) ? (current as FeedbackPane) : home;
  if (current !== pane) actions.openPane(pane);
  if (!workspace.paneFocus) setWorkspace("paneFocus", true);
  return pane;
}

/** Ask before acting. A second request replaces the first (the first was
 * not answered with `y`, so it was not run). `overlay` names the overlay
 * that shows the question in its own footer; without it a pane does, and
 * that pane is given the keys. */
export function armConfirm(request: ConfirmRequest, overlay?: OverlayOwner): void {
  const hadKeys = overlay !== undefined || (workspace.paneFocus && FEEDBACK_PANES.includes(workspace.paneView ?? ""));
  const owner: ConfirmOwner = overlay ?? `pane:${focusOwningPane(request.home)}`;
  tail = null;
  setArmed({ ...request, owner, guardUntil: hadKeys ? 0 : Date.now() + CONFIRM_GUARD_MS });
  sayAction(request.key, confirmText(request));
}

/** Drop the pending confirmation without a word (tests, pane teardown). */
export function clearConfirm(): void {
  setArmed(null);
  tail = null;
}

export interface ConfirmKey {
  name?: string;
  sequence?: string;
  ctrl?: boolean;
  meta?: boolean;
  eventType?: string;
}

/** One printable character (no control code, no escape sequence). */
function printable(seq: string): boolean {
  return seq.length === 1 && seq >= " " && seq !== "\x7f";
}

/** The character a key's name stands for, "" when it is not one. */
function namedChar(name: string): string {
  if (name === "space") return " ";
  return name.length === 1 ? name : "";
}

/** The character a key would type, "" when it types none. */
function textChar(key: ConfirmKey): string {
  if (key.ctrl || key.meta) return "";
  const seq = key.sequence ?? "";
  return printable(seq) ? seq : namedChar(key.name ?? "");
}

/** Append typed text to the message draft: the store field and the
 * composer's own buffer. */
function keepText(text: string): void {
  const next = `${activeTab().chatDraft ?? ""}${text}`;
  actions.setChatDraft(next);
  actions.setPendingChatDraft(next);
}

/** A question armed from elsewhere was just answered by a character: a
 * sentence may be going on. `first` is that character until the sentence
 * is seen to go on (it then joins the draft); `kept` is the request's
 * "was not stopped" text when that was the answer. */
interface Tail {
  key: string;
  first: string;
  kept: string | null;
}
let tail: Tail | null = null;

/** Start watching for a sentence after the answer `char`. */
function startTail(request: ArmedConfirm, char: string, ran: boolean, now: number): void {
  tail = null;
  if (request.guardUntil === 0 || char === "") return;
  noteTextKey(now);
  tail = { key: request.key, first: char, kept: ran ? null : request.kept };
}

/** With no question pending: is this key the rest of a sentence whose
 * first key answered one? Then it is text for the draft, not a pane key. */
function tailTakes(key: ConfirmKey, now: number): boolean {
  const current = tail;
  if (!current) return false;
  const char = textChar(key);
  if (char === "" || !typingBurst(now) || !workspace.paneFocus) {
    tail = null;
    return false;
  }
  noteTextKey(now);
  keepText(`${current.first}${char}`);
  if (current.first !== "" && current.kept) sayAction(current.key, `${current.kept} ${TYPED_ON_HINT}`);
  current.first = "";
  return true;
}

/** Is this key text rather than an answer? Inside the guard every key is
 * held back; after it, a character that continues a typing burst. */
function guardedKey(request: ArmedConfirm, char: string, now: number): boolean {
  return now < request.guardUntil || (char !== "" && typingBurst(now));
}

/** A guarded key: the question stays; a character is kept as text and the
 * question says so. */
function holdBack(char: string, now: number): void {
  if (char === "") return;
  noteTextKey(now);
  keepText(char);
  setWorkspace("paneConfirm", "hint", TYPING_HINT);
}

function isYes(key: ConfirmKey): boolean {
  return (key.name ?? "").toLowerCase() === "y" && !key.ctrl && !key.meta;
}

function overlayAbovePane(): boolean {
  return workspace.listOverlay != null || workspace.teamDetailId != null;
}

/** Does the place that shows the question hold the keyboard? */
export function ownerHasKeys(owner: ConfirmOwner): boolean {
  if (owner === "overlay:workflow") return workspace.listOverlay === "workflow";
  if (owner === "overlay:team") return workspace.teamDetailId != null;
  // 2027-01-01: the run overlay's `x` asks too (D5).
  if (owner === "overlay:exec") return workspace.execDetailId != null;
  return workspace.paneFocus && `pane:${workspace.paneView}` === owner && !overlayAbovePane();
}

/** The owner lost the keys: the question can no longer be answered where
 * it is read. Nothing is run and the object is said to be kept. */
function lapse(request: ArmedConfirm): void {
  setArmed(null);
  sayAction(request.key, request.kept);
}

/** Lapse the pending confirmation as soon as its owner loses the keys, so
 * the question leaves the screen then and not at the next key. Call it
 * once, inside the app's reactive root. */
export function watchConfirmOwner(): void {
  createEffect(() => {
    const request = workspace.paneConfirm;
    if (request && !ownerHasKeys(request.owner)) lapse(request);
  });
}

/**
 * Answer the pending confirmation with a key. Returns true when the key
 * was the answer (the caller must not let it act anywhere else); false
 * when nothing was pending, or the question lapsed because its owner no
 * longer holds the keys (the key then goes where the keyboard is).
 */
export function answerConfirm(key: ConfirmKey, now: number = Date.now()): boolean {
  if (key.eventType === "release") return false;
  const request = workspace.paneConfirm;
  if (!request) return tailTakes(key, now);
  if (!ownerHasKeys(request.owner)) {
    lapse(request);
    return false;
  }
  const char = textChar(key);
  // Typed while the keys were being moved here, or part of a sentence:
  // neither an answer nor a key for anything else. The question stays.
  if (guardedKey(request, char, now)) {
    holdBack(char, now);
    return true;
  }
  const yes = isYes(key);
  setArmed(null);
  startTail(request, char, yes, now);
  if (yes) void request.run();
  else sayAction(request.key, request.kept);
  return true;
}

interface KeyEventLike extends ConfirmKey {
  stopPropagation(): void;
  preventDefault?(): void;
}

interface KeyInputLike {
  prependListener(event: "keypress", listener: (ev: KeyEventLike) => void): void;
}

const installedOn = new WeakSet<object>();

/** Install the answer listener, once per renderer. Call it AFTER the keymap
 * is created so prepend ordering puts it first in the keypress dispatch. */
export function installConfirmKeyInterceptor(renderer: { keyInput: KeyInputLike }): void {
  if (installedOn.has(renderer.keyInput)) return;
  installedOn.add(renderer.keyInput);
  renderer.keyInput.prependListener("keypress", (ev) => {
    if (!answerConfirm(ev)) return;
    ev.stopPropagation();
    ev.preventDefault?.();
  });
}
