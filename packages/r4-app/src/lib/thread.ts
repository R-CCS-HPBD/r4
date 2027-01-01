/**
 * What one Thread shows (plan section 5, centre and right panel): the
 * core's thread rows and live line, whether a turn runs, the honest
 * `detail: limited` notice, the open Ask for the card above the composer,
 * and the breadcrumb of a Task's Thread. Pure; every row comes from the
 * core's `renderLines`. Task ux-w2-05.
 */

import { NO_TITLE, openAsks, renderLines, runningTurn, tableGet, turnsOf } from "../ui";
import type { Ask, SessionView, StreamStatus, Task, ThreadUi, Turn } from "../ui";
import { CHAR_PX, LIMITED_NOTICE, MAX_COLUMNS, MIN_COLUMNS, STALE_NOTICE, UNMEASURED_COLUMNS } from "../types";
import { WELCOME_KEYS } from "./keys";
import type { Crumb, RunLink, ThreadOptions, ThreadParts, ThreadPhase, TurnRetry } from "../types";

function positiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/**
 * Columns for a Thread whose content box is `widthPx` pixels wide:
 * `floor(widthPx / charPx)`, clamped to [MIN_COLUMNS, MAX_COLUMNS], so the
 * rows the core lays out in that many columns are never wider than the box.
 *
 * - `charPx` is the measured width of one character of the Thread's font
 *   (lib/measure.ts `cellWidth`); absent, or not a finite number above 0:
 *   CHAR_PX.
 * - A width that is not a finite number above 0 (nothing laid out yet)
 *   gives UNMEASURED_COLUMNS.
 */
export function columnsFor(widthPx: number, charPx?: number): number {
  if (!positiveFinite(widthPx)) return UNMEASURED_COLUMNS;
  const unit = charPx !== undefined && positiveFinite(charPx) ? charPx : CHAR_PX;
  return Math.min(MAX_COLUMNS, Math.max(MIN_COLUMNS, Math.floor(widthPx / unit)));
}

/**
 * The open Ask the card shows for this Thread, from `openAsks(view)`
 * (core; oldest first):
 *
 * - `taskId` given: the first open Ask whose `taskId` is that Task.
 * - Else: the first open Ask of the session, whatever its Task (the plan:
 *   a child's Ask is answered from the parent conversation).
 * - None → undefined.
 */
export function askFor(view: SessionView, taskId?: string): Ask | undefined {
  const asks = openAsks(view);
  if (taskId === undefined) return asks[0];
  return asks.find((ask) => ask.taskId === taskId);
}

function taskCrumb(sid: string, taskId: string, title: string): Crumb {
  return { label: title, route: { page: "task", sid, taskId } };
}

/**
 * The breadcrumb of a Task's Thread; [] when `taskId` is undefined.
 *
 *   [ { label: <session title, or "New conversation" when "" after trim>,
 *       route: { page: "session", sid } },
 *     ...one crumb per ancestor of the Task, the root first:
 *       { label: task.title, route: { page: "task", sid, taskId: task.id } },
 *     { label: <the Task's title, or taskId when the Task is not in the
 *       view>, route: { page: "task", sid, taskId } } ]
 *
 * Ancestors follow `parentId` through `view.tasks` (core `tableGet`); the
 * walk stops at a parent that is not in the view and at a cycle (an id
 * seen before is never added twice).
 */
export function crumbs(view: SessionView, sid: string, taskId?: string): Crumb[] {
  if (taskId === undefined) return [];
  const session = { label: view.session.title.trim() || NO_TITLE, route: { page: "session", sid } as const };
  const task = tableGet(view.tasks, taskId);
  const ancestors: Crumb[] = [];
  const seen = new Set([taskId]);
  let parentId = task?.parentId;
  while (parentId !== undefined) {
    if (seen.has(parentId)) break;
    const parent = tableGet(view.tasks, parentId);
    if (parent === undefined) break;
    ancestors.unshift(taskCrumb(sid, parent.id, parent.title));
    seen.add(parentId);
    parentId = parent.parentId;
  }
  return [session, ...ancestors, taskCrumb(sid, taskId, task?.title ?? taskId)];
}

const WORKFLOW_ID_PREFIX = "workflow:";

/** The execution id of a workflow run's Task: the rest of an id
 * `workflow:<execution_id>` (core `taskIds.workflow`), else the
 * `external.runId` of a Task of kind `workflow`. A `runId` alone is not
 * enough: a team-up plan run carries one too, and it is no execution. */
function executionIdOf(task: Task): string | undefined {
  if (task.id.startsWith(WORKFLOW_ID_PREFIX)) return task.id.slice(WORKFLOW_ID_PREFIX.length) || undefined;
  if (task.kind !== "workflow") return undefined;
  return task.external?.runId || undefined;
}

/**
 * The workflow run Task `taskId` belongs to: the Task itself or its nearest
 * ancestor (through `parentId`; a missing parent or a cycle ends the walk)
 * that is a workflow run. `{ id: <execution id>, route: { page: "workflow",
 * executionId } }`, or undefined.
 */
export function runLink(view: SessionView, taskId?: string): RunLink | undefined {
  const seen = new Set<string>();
  let id = taskId;
  while (id !== undefined && !seen.has(id)) {
    seen.add(id);
    const task = tableGet(view.tasks, id);
    if (task === undefined) return undefined;
    const executionId = executionIdOf(task);
    if (executionId !== undefined) return { id: executionId, route: { page: "workflow", executionId } };
    id = task.parentId;
  }
  return undefined;
}

function renderUi(options: ThreadOptions): ThreadUi {
  const ui: ThreadUi = { now: options.now, welcomeKeys: WELCOME_KEYS };
  if (options.taskId !== undefined) ui.taskId = options.taskId;
  if (options.expand !== undefined) ui.expand = options.expand;
  if (options.focus !== undefined) ui.focus = options.focus;
  if (options.tzOffsetMin !== undefined) ui.tzOffsetMin = options.tzOffsetMin;
  return ui;
}

function noticeFor(view: SessionView, limited: boolean): string | undefined {
  if (view.stale && view.lastSeq > 0) return STALE_NOTICE;
  if (limited) return LIMITED_NOTICE;
  return undefined;
}

/**
 * Is `view` a session the app knows only by id: nothing but a snapshot can
 * start it, and none came yet (`store.open` makes this placeholder, so
 * "no view" is not the test). A session that had a snapshot and waits for
 * a fresh one keeps its rows and is not one.
 */
export function awaitsSnapshot(view: SessionView | undefined): boolean {
  if (view === undefined) return true;
  if (!view.stale || view.lastSeq > 0) return false;
  const { title, venue, model } = view.session;
  return title === "" && venue === "" && model === "" && view.turns.order.length === 0;
}

/**
 * The phase of a Thread (types.ts `ThreadPhase`):
 *
 * - the view had its snapshot (`awaitsSnapshot` false) → `ready`;
 * - else by the stream: `retrying` → `retrying`; `closed` → `missing` when
 *   `listed` is false (the server's list loaded and does not have the
 *   session), else `failed`; anything else (connecting, open, not opened
 *   yet) → `loading`.
 */
export function threadPhase(view: SessionView | undefined, stream?: StreamStatus, listed?: boolean): ThreadPhase {
  if (!awaitsSnapshot(view)) return "ready";
  if (stream === "retrying") return "retrying";
  if (stream !== "closed") return "loading";
  return listed === false ? "missing" : "failed";
}

/** Failures of the model call: sending the same message again can work. */
const RETRYABLE: readonly string[] = ["rate_limit", "model", "timeout"];

function failedAtModel(turn: Turn): boolean {
  const kind = turn.blocks.findLast((block) => block.error !== undefined)?.error?.kind;
  return kind !== undefined && RETRYABLE.includes(kind);
}

/**
 * The message to send again: the session's newest turn (not a Task's)
 * ended `failed` at the model, it had a user message, and no turn runs.
 */
export function turnRetry(view: SessionView): TurnRetry | undefined {
  const turns = turnsOf(view);
  const last = turns.at(-1);
  if (last === undefined || last.status !== "failed" || last.user.trim() === "") return undefined;
  return failedAtModel(last) ? { turnId: last.id, text: last.user } : undefined;
}

function waitingParts(phase: ThreadPhase): ThreadParts {
  return { loading: phase === "loading", phase, thread: [], live: [], running: false, limited: false, crumbs: [] };
}

function optionalParts(view: SessionView, limited: boolean, options: ThreadOptions): Partial<ThreadParts> {
  const extra: Partial<ThreadParts> = {};
  const notice = noticeFor(view, limited);
  if (notice !== undefined) extra.notice = notice;
  const ask = askFor(view, options.taskId);
  if (ask !== undefined) extra.ask = ask;
  const run = runLink(view, options.taskId);
  if (run !== undefined) extra.run = run;
  const retry = options.taskId === undefined ? turnRetry(view) : undefined;
  if (retry !== undefined) extra.retry = retry;
  return extra;
}

/**
 * Everything a ThreadPane draws for session `sid`.
 *
 * - `phase = threadPhase(view, options.stream, options.listed)`. Not
 *   `ready` → `{ loading: phase === "loading", phase, thread: [], live: [],
 *   running: false, limited: false, crumbs: [] }` (no other key).
 * - Else `rows = renderLines(view, options.width, ui)` (core) with
 *   `ui = { now: options.now, taskId: options.taskId, expand:
 *   options.expand, focus: options.focus, tzOffsetMin: options.tzOffsetMin,
 *   welcomeKeys: WELCOME_KEYS }` (keys whose value is undefined are left
 *   out), and:
 *     loading: false
 *     phase:   "ready"
 *     thread:  rows whose `region` is "thread", in order
 *     live:    rows whose `region` is "live", in order
 *     running: `runningTurn(view, options.taskId) !== undefined` (core)
 *     limited: `view.session.detail === "limited"`
 *     notice:  STALE_NOTICE when `view.stale && view.lastSeq > 0`, else
 *              LIMITED_NOTICE when limited, else no `notice` key
 *     ask:     `askFor(view, options.taskId)`; no `ask` key when undefined
 *     crumbs:  `crumbs(view, sid, options.taskId)`
 *     run:     `runLink(view, options.taskId)`; no `run` key when undefined
 *     retry:   `turnRetry(view)` for the session's Thread (no `taskId`)
 *              while nothing runs; no `retry` key otherwise
 */
export function threadParts(view: SessionView | undefined, sid: string, options: ThreadOptions): ThreadParts {
  const phase = threadPhase(view, options.stream, options.listed);
  if (view === undefined || phase !== "ready") return waitingParts(phase);
  const rows = renderLines(view, options.width, renderUi(options));
  const limited = view.session.detail === "limited";
  const running = runningTurn(view, options.taskId) !== undefined;
  const parts: ThreadParts = {
    loading: false,
    phase,
    thread: rows.filter((row) => row.region === "thread"),
    live: rows.filter((row) => row.region === "live"),
    running,
    limited,
    crumbs: crumbs(view, sid, options.taskId),
    ...optionalParts(view, limited, options),
  };
  if (running) delete parts.retry;
  return parts;
}
