/**
 * Entering and leaving a child Thread, and Ctrl+G (plan section 2.6,
 * "Entering" and "Asks belong to a Task"). Pure: the mount keeps a
 * `ThreadPath` and hands its last id to the core as `ThreadUi.taskId`; the
 * core then draws that Task's turns, the breadcrumb and the read-only
 * composer row.
 */

import { gatedRuns, nextAsk } from "../../../../r4-console-core/src/tasks/index";
import { type SessionView, type Task, type ViewState, TASK_KINDS, sessionView } from "../../../../r4-console-core/src/view/index";
import { tableGet } from "../../../../r4-console-core/src/view/state";
import { SEP } from "../../../../r4-console-core/src/render/index";
import { KEY } from "../keys-vocab";
import type { EnterResult, GotoAsk, ThreadPath } from "./types";

export const TASK_GONE = "that task is no longer listed";

export const NO_OPEN_ASK = "nothing is waiting for you";

/** Ctrl+G with no open Ask while a run is parked at a manual gate
 * (2026-12-25): the header counts it, so "nothing" would be wrong. */
export const GATE_WAITS = "a run waits for approval at a gate: ^T tasks, then . on its row";

/** A chain of parents longer than this is cut (a parent cycle off the wire). */
export const MAX_PATH = 16;

export function sessionPath(): ThreadPath {
  return { taskIds: [] };
}

/** A Task can be entered when its kind is one of the contract's
 * (`TASK_KINDS`: agent, teamup, role, loop, iteration, workflow, step,
 * job). The plan node (`plan`) and a kind this client does not know cannot. */
export function canEnter(task: Pick<Task, "kind">): boolean {
  return (TASK_KINDS as readonly string[]).includes(task.kind);
}

function taskChain(view: SessionView, task: Task): string[] {
  const taskIds: string[] = [];
  const seen = new Set<string>();
  let current: Task | undefined = task;
  while (current && !seen.has(current.id) && taskIds.length < MAX_PATH) {
    taskIds.unshift(current.id);
    seen.add(current.id);
    current = current.parentId === undefined ? undefined : tableGet(view.tasks, current.parentId);
  }
  return taskIds;
}

/**
 * Show the Thread of Task `taskId` of `view`.
 *
 * - The Task is not in `view.tasks`: `{ path, toast: TASK_GONE }` with the
 *   same `path` object.
 * - `canEnter` says no: `{ path, toast }` with the same `path` object and
 *   the toast `a <kind> has no thread to open`.
 * - Else `{ path: { taskIds } }` with no `toast` key, where `taskIds` is the
 *   Task's chain of parents inside `view.tasks`, outermost first, ending in
 *   `taskId`. The chain follows `parentId` while the parent is a Task of the
 *   view, stops at an id it has seen (a cycle) and holds at most `MAX_PATH`
 *   ids (the ones nearest the Task). The path never depends on the old
 *   path: entering from the Tasks list at any depth gives the whole
 *   breadcrumb.
 */
export function enterTask(path: ThreadPath, view: SessionView, taskId: string): EnterResult {
  const task = tableGet(view.tasks, taskId);
  if (!task) return { path, toast: TASK_GONE };
  if (!canEnter(task)) return { path, toast: `a ${task.kind} has no thread to open` };
  return { path: { taskIds: taskChain(view, task) } };
}

/** Esc or Left: up one level. The path without its last id; the same
 * object when it is already empty. */
export function leaveTask(path: ThreadPath): ThreadPath {
  return path.taskIds.length === 0 ? path : { taskIds: path.taskIds.slice(0, -1) };
}

/** The Task whose Thread is on screen (`ThreadUi.taskId`); undefined for
 * the session's own Thread. */
export function currentTaskId(path: ThreadPath): string | undefined {
  return path.taskIds[path.taskIds.length - 1];
}

/** The path after the view changed (a restart rebuilt the tree): its
 * longest prefix in which every id is a Task of `view.tasks`. The same
 * object when nothing is cut. */
export function reconcilePath(path: ThreadPath, view: SessionView): ThreadPath {
  const firstGone = path.taskIds.findIndex((id) => tableGet(view.tasks, id) === undefined);
  return firstGone === -1 ? path : { taskIds: path.taskIds.slice(0, firstGone) };
}

/** The composer row of a Thread that cannot be typed into, in the core's
 * words: null for the session's own Thread, for a Task that is `steerable`
 * and for a Task the view does not have; `read-only step · esc back` for a
 * step; `read-only child · esc back` for any other Task. */
export function readOnlyLabel(view: SessionView, path: ThreadPath): string | null {
  const taskId = currentTaskId(path);
  if (taskId === undefined) return null;
  const task = tableGet(view.tasks, taskId);
  if (!task || task.steerable) return null;
  return `read-only ${task.kind === "step" ? "step" : "child"}${SEP}${KEY.back}`;
}

/**
 * Ctrl+G: the open Ask after `current` in age order over every session
 * (the core's `nextAsk(state, current)`: the oldest when `current` is
 * undefined or no longer open; it wraps).
 *
 * - No open Ask: `{ kind: "none", toast: NO_OPEN_ASK }`, or `GATE_WAITS`.
 * - The Ask is in session `focusSid`:
 *   `{ kind: "here", sid, askId, path }` (`path` is the target's `path`).
 * - Else `{ kind: "elsewhere", sid, askId, path, toast }` with the toast
 *   `a request waits in session "<title>"`, the title being the
 *   session's title, or its id when the title is empty.
 */
export function gotoAsk(state: ViewState, current: string | undefined, focusSid: string): GotoAsk {
  const target = nextAsk(state, current);
  if (!target) return { kind: "none", toast: gatedRuns(state).length > 0 ? GATE_WAITS : NO_OPEN_ASK };
  const fields = { sid: target.sid, askId: target.ask.id, path: target.path };
  if (target.sid === focusSid) return { kind: "here", ...fields };
  const title = sessionView(state, target.sid)?.session.title || target.sid;
  return { kind: "elsewhere", ...fields, toast: `a request waits in session "${title}"` };
}
