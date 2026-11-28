/**
 * What one Thread shows (plan section 5, centre and right panel): the
 * core's thread rows and live line, whether a turn runs, the honest
 * `detail: limited` notice, the open Ask for the card above the composer,
 * and the breadcrumb of a Task's Thread. Pure; every row comes from the
 * core's `renderLines`. Task ux-w2-05.
 */

import { openAsks, renderLines, runningTurn, tableGet } from "../ui";
import type { Ask, SessionView, ThreadUi } from "../ui";
import { CHAR_PX, LIMITED_NOTICE, MAX_COLUMNS, MIN_COLUMNS, STALE_NOTICE } from "../types";
import type { Crumb, ThreadOptions, ThreadParts } from "../types";

function positiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/**
 * Columns for a Thread `widthPx` pixels wide: `floor(widthPx / charPx)`,
 * clamped to [MIN_COLUMNS, MAX_COLUMNS]. A width that is not a finite
 * number above 0 gives MIN_COLUMNS. `charPx` defaults to CHAR_PX.
 */
export function columnsFor(widthPx: number, charPx?: number): number {
  const unit = charPx ?? CHAR_PX;
  if (!positiveFinite(widthPx) || !positiveFinite(unit)) return MIN_COLUMNS;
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
 *   [ { label: <session title, or "new session" when "" after trim>,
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
  const session = { label: view.session.title.trim() || "new session", route: { page: "session", sid } as const };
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

function renderUi(options: ThreadOptions): ThreadUi {
  const ui: ThreadUi = { now: options.now };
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
 * Everything a ThreadPane draws for session `sid`.
 *
 * - `view` undefined → `{ loading: true, thread: [], live: [], running:
 *   false, limited: false, crumbs: [] }` (no `notice`, no `ask` key).
 * - Else `rows = renderLines(view, options.width, ui)` (core) with
 *   `ui = { now: options.now, taskId: options.taskId, expand:
 *   options.expand, focus: options.focus, tzOffsetMin: options.tzOffsetMin }`
 *   (keys whose value is undefined are left out), and:
 *     loading: false
 *     thread:  rows whose `region` is "thread", in order
 *     live:    rows whose `region` is "live", in order
 *     running: `runningTurn(view, options.taskId) !== undefined` (core)
 *     limited: `view.session.detail === "limited"`
 *     notice:  STALE_NOTICE when `view.stale && view.lastSeq > 0`, else
 *              LIMITED_NOTICE when limited, else no `notice` key
 *     ask:     `askFor(view, options.taskId)`; no `ask` key when undefined
 *     crumbs:  `crumbs(view, sid, options.taskId)`
 */
export function threadParts(view: SessionView | undefined, sid: string, options: ThreadOptions): ThreadParts {
  if (view === undefined) {
    return { loading: true, thread: [], live: [], running: false, limited: false, crumbs: [] };
  }
  const rows = renderLines(view, options.width, renderUi(options));
  const limited = view.session.detail === "limited";
  const parts: ThreadParts = {
    loading: false,
    thread: rows.filter((row) => row.region === "thread"),
    live: rows.filter((row) => row.region === "live"),
    running: runningTurn(view, options.taskId) !== undefined,
    limited,
    crumbs: crumbs(view, sid, options.taskId),
  };
  const notice = noticeFor(view, limited);
  if (notice !== undefined) parts.notice = notice;
  const ask = askFor(view, options.taskId);
  if (ask !== undefined) parts.ask = ask;
  return parts;
}
