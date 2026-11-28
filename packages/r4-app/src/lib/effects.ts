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
  askById,
  askCommand,
  openAsks,
  sessionView,
  sessionViews,
  takeQueued,
} from "../ui";
import { type AppAction, APP_TITLE, type CreateOutcome, type Route } from "../types";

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

function answerAction(effect: { sid: string; askId: string; index: number }, state: ConsoleState): AppAction {
  const ask = askOf(state, effect.sid, effect.askId);
  if (ask === undefined || ask.state !== "open") return NONE;
  const option = ask.options[effect.index];
  if (option === undefined) return NONE;
  const command = askCommand(effect.sid, ask, { kind: "answer", askId: ask.id, optionId: option.id });
  return { kind: "send", command };
}

/**
 * What a Task tree effect does (console-ui TaskTree `onEffect`):
 *
 * - `enter` → navigate to `{ page: "task", sid, taskId }`.
 * - `ask` → navigate to the Thread that holds the Ask: the Ask (core
 *   `askById` on the session's view, `sessionView(state.view, sid)`) has a
 *   `taskId` → `{ page: "task", sid, taskId }`; else
 *   `{ page: "session", sid }`. Session or Ask unknown → session route.
 * - `answer` → the Ask's option at `index` (`ask.options[index]`):
 *   send `askCommand(sid, ask, { kind: "answer", askId: ask.id, optionId })`
 *   (console-ui). Unknown session, unknown Ask, Ask not `open`, or no
 *   option at `index` → none.
 * - `close` → none.
 */
export function taskAction(effect: TaskListEffect, state: ConsoleState): AppAction {
  switch (effect.kind) {
    case "enter":
      return { kind: "navigate", route: { page: "task", sid: effect.sid, taskId: effect.taskId } };
    case "ask":
      return askRoute(effect, state);
    case "answer":
      return answerAction(effect, state);
    default:
      return NONE;
  }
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

function routeTitle(state: ConsoleState, route: Route): string {
  if (route.page !== "session" && route.page !== "task") return APP_TITLE;
  const title = sessionView(state.view, route.sid)?.session.title.trim();
  return `${title === undefined || title === "" ? "new session" : title} · ${APP_TITLE}`;
}

/**
 * The document title for `route`:
 *
 * - The number of open Asks across every session of `state.view` (core
 *   `sessionViews` + `openAsks`) is n. Prefix `(n) ` when n > 0.
 * - home or missing → `R4` (APP_TITLE).
 * - session or task → `<title> · R4`, where title is the session's title
 *   from the view, or "new session" when it is "" after trim or the
 *   session is not in the view.
 *
 *   "R4", "(2) R4", "Notes · R4", "(1) new session · R4"
 */
export function documentTitle(state: ConsoleState, route: Route): string {
  const count = openAskCount(state);
  const prefix = count > 0 ? `(${count}) ` : "";
  return prefix + routeTitle(state, route);
}
