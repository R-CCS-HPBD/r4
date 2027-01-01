/**
 * What the app does with the effects of the shared components (composer,
 * Task tree) and with the answer to `session.create`. Pure: the mount
 * performs the returned action. Task ux-w2-06.
 */

import {
  type Ask,
  type CommandResult,
  type ComposerEffect,
  type ComposerState,
  type ConsoleState,
  type TaskListEffect,
  NO_TITLE,
  askById,
  openAsks,
  sessionView,
  sessionViews,
  takeQueued,
} from "../ui";
import { type AppAction, APP_TITLE, type CreateOutcome, PHASE_TITLE, type Route } from "../types";
import { threadPhase } from "./thread";

const NONE: AppAction = { kind: "none" };
const NO_SESSION_ID = "the server sent no session id";

/**
 * The command of a composer effect in session `sid`:
 *
 *   send   → { kind: "turn.send", sid, text }
 *   stop   → { kind: "turn.stop", sid }
 *   queued → none (the composer keeps it; `drainQueue` sends it later)
 *
 * As an AppAction: `{ kind: "send", command }` or `{ kind: "none" }`.
 */
export function composerAction(effect: ComposerEffect, sid: string): AppAction {
  switch (effect.kind) {
    case "send":
      return { kind: "send", command: { kind: "turn.send", sid, text: effect.text } };
    case "stop":
      return { kind: "send", command: { kind: "turn.stop", sid } };
    default:
      return NONE;
  }
}

/**
 * When the session's turn has just ended (`wasRunning` true, `running`
 * false), take the oldest queued message (console-ui `takeQueued`) and
 * send it: `{ state, command: { kind: "turn.send", sid, text } }`.
 * Otherwise, or when nothing is queued: `{ state: composer }` (the SAME
 * object, no `command` key).
 */
export function drainQueue(
  composer: ComposerState,
  wasRunning: boolean,
  running: boolean,
  sid: string,
): { state: ComposerState; command?: { kind: "turn.send"; sid: string; text: string } } {
  if (!wasRunning || running) return { state: composer };
  const taken = takeQueued(composer);
  if (taken.text === undefined) return { state: composer };
  return { state: taken.state, command: { kind: "turn.send", sid, text: taken.text } };
}

function askOf(state: ConsoleState, sid: string, askId: string): Ask | undefined {
  const view = sessionView(state.view, sid);
  return view === undefined ? undefined : askById(view, askId);
}

function askRoute(effect: { sid: string; askId: string }, state: ConsoleState): AppAction {
  const ask = askOf(state, effect.sid, effect.askId);
  const route: Route =
    ask?.taskId === undefined
      ? { page: "session", sid: effect.sid }
      : { page: "task", sid: effect.sid, taskId: ask.taskId };
  return { kind: "navigate", route };
}

/**
 * What a Task tree effect does (console-ui TaskTree `onEffect`):
 *
 * - `enter` → navigate to `{ page: "task", sid, taskId }`.
 * - `ask` → navigate to the Thread that holds the Ask: the Ask (core
 *   `askById` on the session's view, `sessionView(state.view, sid)`) has a
 *   `taskId` → `{ page: "task", sid, taskId }`; else
 *   `{ page: "session", sid }`. Session or Ask unknown → session route.
 *   (A digit on a Needs you row gives this effect too: the Task tree
 *   never answers an Ask, its card does.)
 * - `close` (Escape with no filter, ArrowLeft) → `{ kind: "close" }`: the
 *   mount closes the Activity panel and shows the conversation again.
 */
export function taskAction(effect: TaskListEffect, state: ConsoleState): AppAction {
  switch (effect.kind) {
    case "enter":
      return { kind: "navigate", route: { page: "task", sid: effect.sid, taskId: effect.taskId } };
    case "ask":
      return askRoute(effect, state);
    case "close":
      return { kind: "close" };
    default:
      return NONE;
  }
}

/**
 * Is the Activity panel open after the app arrived at `route`?
 *
 * - A Task route always shows the panel (the Task's Thread lives in it).
 * - A session route in the narrow layout closes it: there the panel takes
 *   the conversation's place, and going to a session means going to its
 *   conversation.
 * - Anything else leaves it as it is (`open`).
 */
export function panelAfter(open: boolean, route: Route, narrow: boolean): boolean {
  if (route.page === "task") return true;
  if (route.page === "session" && narrow) return false;
  return open;
}

function sessionIdOf(data: unknown): string | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const sid = (data as { session_id?: unknown }).session_id;
  return typeof sid === "string" && sid !== "" ? sid : undefined;
}

/**
 * The outcome of `session.create` (the Transport's CommandResult):
 *
 * - `ok` false → `{ ok: false, error: result.error }`.
 * - `ok` true and `data` is an object with a non-empty string
 *   `session_id` → `{ ok: true, sid, route: { page: "session", sid },
 *   start: { kind: "venue.start", sid } }`.
 * - Else → `{ ok: false, error: "the server sent no session id" }`.
 */
export function createOutcome(result: CommandResult): CreateOutcome {
  if (!result.ok) return { ok: false, error: result.error };
  const sid = sessionIdOf(result.data);
  if (sid === undefined) return { ok: false, error: NO_SESSION_ID };
  return { ok: true, sid, route: { page: "session", sid }, start: { kind: "venue.start", sid } };
}

function openAskCount(state: ConsoleState): number {
  return sessionViews(state.view).reduce((count, view) => count + openAsks(view).length, 0);
}

function sessionTitle(state: ConsoleState, sid: string, listed: boolean | undefined): string {
  const view = sessionView(state.view, sid);
  const phase = threadPhase(view, state.streams[sid], listed);
  if (phase !== "ready") return PHASE_TITLE[phase];
  return view?.session.title.trim() || NO_TITLE;
}

function routeTitle(state: ConsoleState, route: Route, listed: boolean | undefined): string {
  if (route.page !== "session" && route.page !== "task") return APP_TITLE;
  return `${sessionTitle(state, route.sid, listed)} · ${APP_TITLE}`;
}

/**
 * The document title for `route`:
 *
 * - The number of open Asks across every session of `state.view` (core
 *   `sessionViews` + `openAsks`) is n. Prefix `(n) ` when n > 0.
 * - home or missing → `R4` (APP_TITLE).
 * - session or task → `<title> · R4`. While the session is not on screen
 *   (lib/thread.ts `threadPhase(view, state.streams[sid], listed)` is not
 *   `ready`) the title is PHASE_TITLE of the phase: `Loading`,
 *   `Reconnecting`, `Not loaded`, `Not found`. Else it is the session's
 *   title from the view, or "new session" when that is "" after trim.
 *
 *   "R4", "(2) R4", "Notes · R4", "(1) new session · R4", "Not found · R4"
 */
export function documentTitle(state: ConsoleState, route: Route, listed?: boolean): string {
  const count = openAskCount(state);
  const prefix = count > 0 ? `(${count}) ` : "";
  return prefix + routeTitle(state, route, listed);
}
