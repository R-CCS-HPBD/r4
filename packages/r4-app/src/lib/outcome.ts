/**
 * What the app says when a command did not go through (UX review
 * 2026-12-30: web-next-rubric-01, -02, -18). Pure: the mount (App.tsx)
 * keeps the notices and performs their next step.
 *
 * A failed command is never silent and never loses what the user typed:
 * one plain sentence says what failed, the server's own words are the
 * secondary detail, and the next step is a control this app has (Retry,
 * Sign in) or none.
 */

import { type Command, type CommandResult, type ComposerState, composerInput } from "../ui";

/** The pane a command was sent from, and where its notice shows: the
 * conversation (above the composer) or the Activity panel. */
export type NoticePlace = "conversation" | "panel";

/** The control a notice offers. */
export type NoticeNext = "retry" | "signin" | "none";

export interface SendNotice {
  /** Given by the mount; a later notice has a larger id. */
  id: number;
  place: NoticePlace;
  sid: string;
  /** One sentence: what failed, why, and what to do. */
  sentence: string;
  /** The server's own words (`HTTP 500: boom`); secondary. */
  detail: string;
  next: NoticeNext;
  /** The command that failed; Retry sends it again. */
  command: Command;
  /** The message that was not sent (`turn.send` only). */
  text?: string;
  /** `text` is back in the composer. */
  restored?: boolean;
}

/** The notices on show, oldest first. A pane of a session has the notices
 * that alone hold an unsent message (every one of them: none is replaced)
 * and at most one other, the latest. */
export type Notices = readonly SendNotice[];

export const NO_NOTICES: Notices = Object.freeze([]);

/**
 * What the account bar says once the sign-in ended. The app keeps nothing
 * in the browser's storage (tests/package.test.ts) and the sign-in page
 * would replace this one, so while something typed is unsent (`keepsPage`)
 * Sign in opens in a new tab and this page stays.
 */
export function signInEndedNotice(keepsPage: boolean): string {
  const how = keepsPage
    ? "Sign in opens in a new tab: what you typed stays here, send it again afterwards."
    : "Signing in reloads this page.";
  return `Your sign-in ended. Nothing can be sent until you sign in again. ${how}`;
}

type Failure = Extract<CommandResult, { ok: false }>;

/** Did the server say the sign-in ended? Decided on the status, never on
 * the body's words (`Not authenticated`, `Unauthorized`, ...). */
export function signInEnded(result: CommandResult): boolean {
  return !result.ok && result.status === 401;
}

/** A `stop` of one Task that the server does not serve (501: the route is
 * planned, contracts/web/v1 `task.verb`). The control is then not offered
 * again. */
export function taskStopUnsupported(command: Command, result: CommandResult): boolean {
  return command.kind === "task.verb" && command.verb === "stop" && !result.ok && result.status === 501;
}

const WHAT: Partial<Record<Command["kind"], string>> = {
  "turn.send": "Your message was not sent",
  "turn.stop": "The answer was not stopped",
  "venue.pause": "The session was not paused",
  "venue.resume": "The session was not resumed",
  "ask.answer": "Your answer was not sent",
  "ask.reject": "Your answer was not sent",
  "venue.start": "This conversation could not be started",
};

function whatFailed(command: Command): string | undefined {
  if (command.kind !== "task.verb") return WHAT[command.kind];
  return command.verb === "stop" ? "This task was not stopped" : "This task was not changed";
}

function unsupported(command: Command): string {
  if (command.kind === "task.verb" && command.verb === "stop") {
    return "the server does not support stopping a single task. Stop the whole answer from the conversation.";
  }
  return "the server does not support this yet.";
}

function signInReason(command: Command): string {
  const kept =
    command.kind === "turn.send" ? " Sign in opens in a new tab: your message stays here, send it again afterwards." : "";
  return `your sign-in ended. Sign in again to continue.${kept}`;
}

/** Why, and what to do, after the colon of the sentence. */
function reason(command: Command, failure: Failure): { why: string; next: NoticeNext } {
  const status = failure.status;
  if (status === undefined) return { why: "the server could not be reached. Check your connection, then retry.", next: "retry" };
  if (status === 401) return { why: signInReason(command), next: "signin" };
  if (status === 404) return { why: "the server does not know this conversation.", next: "none" };
  if (status === 501) return { why: unsupported(command), next: "none" };
  if (status >= 500) return { why: "the server answered an error. Retry in a moment.", next: "retry" };
  return { why: "the server refused it.", next: "retry" };
}

function detailOf(failure: Failure): string {
  if (failure.status === undefined || failure.error.startsWith("HTTP ")) return failure.error;
  return `HTTP ${failure.status}: ${failure.error}`;
}

/**
 * The notice of `command`, sent from `place` and answered by `result`;
 * undefined when the command went through, or is one whose failure is shown
 * elsewhere (New chat: `createFailure`; Archive reports in the sidebar; a
 * resync is the stream's own state).
 */
export function failureNotice(command: Command, result: CommandResult, id: number, place: NoticePlace = "conversation"): SendNotice | undefined {
  if (result.ok || !("sid" in command)) return undefined;
  const what = whatFailed(command);
  if (what === undefined) return undefined;
  const { why, next } = reason(command, result);
  const notice: SendNotice = { id, place, sid: command.sid, sentence: `${what}: ${why}`, detail: detailOf(result), next, command };
  if (command.kind === "turn.send") notice.text = command.text;
  return notice;
}

/** What Home (or the sidebar) says when New chat did not go through. The
 * New chat button is the retry. */
export interface CreateFailure {
  sentence: string;
  detail: string;
  next: NoticeNext;
}

const CREATE: Command = { kind: "session.create" };

/** Why New chat failed, and what to do: the New chat button is the retry,
 * so the words name it. */
function createWhy(failure: Failure): string {
  const status = failure.status;
  if (status === undefined) return "the server could not be reached. Check your connection, then try New conversation again.";
  if (status === 401) return "your sign-in ended. Sign in again to continue.";
  if (status >= 500) return "the server answered an error. Try New conversation again in a moment.";
  return "the server refused it.";
}

/** `result`: the answer to `session.create`; `unusable`: what was wrong
 * with an answer that was not an error (it named no session). */
export function createFailure(result: CommandResult, unusable: string): CreateFailure {
  const what = "A new conversation could not be started";
  if (result.ok) return { sentence: `${what}: the server's answer could not be used. Try New conversation again.`, detail: unusable, next: "retry" };
  return { sentence: `${what}: ${createWhy(result)}`, detail: detailOf(result), next: reason(CREATE, result).next };
}

/** A notice whose unsent message lives nowhere else must stay. */
function holdsText(notice: SendNotice | undefined): boolean {
  return notice?.text !== undefined && notice.restored !== true;
}

/** Does a notice alone hold a message the user typed? */
export function holdsUnsent(current: Notices): boolean {
  return current.some(holdsText);
}

function samePane(notice: SendNotice, place: NoticePlace, sid: string): boolean {
  return notice.place === place && notice.sid === sid;
}

/**
 * The notices after `command`, sent from `place`, was answered:
 *
 * - failed, and `failureNotice` has words for it → that notice is added;
 *   of the earlier notices of the same pane and session only those that
 *   alone hold an unsent message stay (nothing typed is dropped, and no
 *   failure is silent: the new notice shows beside them);
 * - went through → the notices of the same pane, session and kind of
 *   command that hold no unsent message are cleared;
 * - else the SAME object.
 */
export function noticesAfter(current: Notices, place: NoticePlace, command: Command, result: CommandResult, id: number): Notices {
  if (!("sid" in command)) return current;
  const sid = command.sid;
  const notice = failureNotice(command, result, id, place);
  if (notice !== undefined) return [...current.filter((old) => !samePane(old, place, sid) || holdsText(old)), notice];
  if (!result.ok) return current;
  const cleared = (old: SendNotice) => samePane(old, place, sid) && old.command.kind === command.kind && !holdsText(old);
  return current.some(cleared) ? current.filter((old) => !cleared(old)) : current;
}

/** The notices without the one called `id`. */
export function without(current: Notices, id: number): Notices {
  return current.some((notice) => notice.id === id) ? current.filter((notice) => notice.id !== id) : current;
}

/** The notices with the unsent message of notice `id` marked as back in
 * the composer. */
export function markRestored(current: Notices, id: number): Notices {
  const found = current.find((notice) => notice.id === id);
  if (found === undefined || found.restored === true) return current;
  return current.map((notice) => (notice === found ? { ...notice, restored: true } : notice));
}

/** The notices of `place` that belong to session `sid`, oldest first. */
export function noticesFor(current: Notices, place: NoticePlace, sid: string | undefined): SendNotice[] {
  return current.filter((notice) => notice.place === place && notice.sid === sid);
}

/** The notice whose unsent message goes back into an empty composer by
 * itself: the oldest one that arrived after notice `seen` and still holds
 * its message. `latest` is the newest id (the next `seen`). */
export function restorable(notices: readonly SendNotice[], seen: number): { notice?: SendNotice; latest: number } {
  const fresh = notices.filter((notice) => notice.id > seen);
  const latest = fresh.reduce((max, notice) => Math.max(max, notice.id), seen);
  const notice = fresh.find(holdsText);
  return notice === undefined ? { latest } : { notice, latest };
}

/** The composer with the unsent `text` back in it. What the user typed
 * since is kept after it, on its own line. */
export function putBack(composer: ComposerState, text: string): ComposerState {
  const typed = composer.text.trim() === "" ? "" : `\n${composer.text}`;
  return composerInput(composer, `${text}${typed}`);
}

/** The composer before a Retry of `notice`: the message that goes out
 * again leaves the input when it is exactly what the input holds. */
export function beforeRetry(composer: ComposerState, notice: SendNotice): ComposerState {
  if (notice.text === undefined || composer.text.trim() !== notice.text) return composer;
  return composerInput(composer, "");
}
