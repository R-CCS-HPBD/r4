/**
 * A sub-agent's event log → the turns of its Task (the UX-C2 spike, part 2).
 *
 * The sub-agent's own tool calls never reach the parent's wire; they are in
 * its event log, read page by page with `inspect_subagent` (polled). A page
 * row is a stored legacy event plus four bookkeeping rows:
 *
 *   session_start   → turn.open (the user line is the task text)
 *   session_resume  → turn.open (a follow-up; the user line is its message)
 *   session_end     → turn.close done
 *   error with `data.status` → an error row, then turn.close failed/stopped
 *
 * Every other row goes through the legacy event table (events.ts) on the
 * child's own Thread, so a child's stream folds to the same block shapes as
 * the session's. Rows are taken once by their log id, so a poll that
 * re-reads a page adds nothing.
 */

import { type Rec, isRecord } from "../view/fields";
import { classifyError } from "./errors";
import { EVENT_HANDLERS } from "./events";
import { type ChildLog, type Projection, count, emit, firstLine, newThread, own, rec, text } from "./state";
import { addError, closeTurn, openTurn } from "./turn";

const TASK_STATES: Readonly<Record<string, string>> = {
  running: "running",
  completed: "done",
  cancelled: "stopped",
  failed: "failed",
};

/** A log read for an agent no `agent_spawn` announced (a console that
 * attached later): its Task comes from the page's session record. */
function ensureTask(p: Projection, at: number, taskId: string, session: Rec): void {
  if (own(p.tasks, taskId)) return;
  const title = firstLine(text(session.task)) || taskId;
  const state = own(TASK_STATES, text(session.status)) ?? "running";
  const task: Rec = { id: taskId, kind: "agent", title, state, steerable: false };
  const parent = text(session.parent_agent_id);
  if (own(p.tasks, parent)) task.parentId = parent;
  emit(p, at, "task.upsert", { task });
  p.tasks[taskId] = { blockId: null, startedAt: at };
}

function childLog(p: Projection, child: string, taskId: string, session: Rec): ChildLog {
  const known = own(p.children, child);
  if (known) return known;
  const log: ChildLog = { thread: newThread(`${child}:t`, taskId), lastEventId: 0, task: text(session.task) };
  p.children[child] = log;
  return log;
}

/** The row's own time; the page's arrival time when it has none. */
function rowTime(row: Rec, at: number): number {
  const parsed = Date.parse(text(row.timestamp));
  return Number.isFinite(parsed) ? parsed : at;
}

type RowHandler = (p: Projection, log: ChildLog, at: number, row: Rec) => void;

const sessionStart: RowHandler = (p, log, at) => {
  closeTurn(p, log.thread, at, "done");
  openTurn(p, log.thread, at, "", log.task);
};

const sessionResume: RowHandler = (p, log, at, row) => {
  closeTurn(p, log.thread, at, "done");
  openTurn(p, log.thread, at, "", text(row.message));
};

/** The log's terminal error row carries `data.status` (`failed` or
 * `cancelled`); a tool executor's error row has none. */
const errorRow: RowHandler = (p, log, at, row) => {
  const data = rec(row.data);
  const message = text(row.message);
  if (typeof data.status !== "string") {
    EVENT_HANDLERS.error?.(p, log.thread, at, data, message);
    return;
  }
  const cancelled = data.status === "cancelled";
  if (!cancelled) addError(p, log.thread, at, classifyError({ message }), firstLine(message) || "the sub-agent failed");
  closeTurn(p, log.thread, at, cancelled ? "stopped" : "failed");
};

const ROW_HANDLERS: Readonly<Record<string, RowHandler>> = {
  session_start: sessionStart,
  session_resume: sessionResume,
  session_end: (p, log, at) => closeTurn(p, log.thread, at, "done"),
  error: errorRow,
};

function projectRow(p: Projection, log: ChildLog, at: number, row: Rec): void {
  const type = text(row.event_type);
  const bookkeeping = own(ROW_HANDLERS, type);
  if (bookkeeping) {
    bookkeeping(p, log, at, row);
    return;
  }
  own(EVENT_HANDLERS, type)?.(p, log.thread, at, rec(row.data), text(row.message));
}

/** The rows of a page the log has not taken yet, by their log id. */
function newRows(log: ChildLog, events: unknown): Rec[] {
  const rows = Array.isArray(events) ? events.filter(isRecord) : [];
  const seen = new Set<number>();
  return rows.filter((row) => {
    const id = count(row.id);
    if (id <= log.lastEventId || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** One `inspect_subagent` page. */
export function subagentLog(p: Projection, at: number, result: Rec): void {
  const session = rec(result.session);
  const child = text(result.session_id) || text(session.id);
  const taskId = text(session.agent_id) || (own(p.taskOfChild, child) ?? "");
  if (child === "" || taskId === "") return;
  // 2026-12-24 (audit AGENT-4): a child no `agent_spawn` announced on this
  // wire (it ran in an earlier session, or before this console attached) is
  // known by its first page, so a client can ask for its next one by Task.
  // No op: the ops of a page are what they were.
  p.taskOfChild[child] ??= taskId;
  ensureTask(p, at, taskId, session);
  const log = childLog(p, child, taskId, session);
  for (const row of newRows(log, result.events)) {
    log.lastEventId = Math.max(log.lastEventId, count(row.id));
    projectRow(p, log, rowTime(row, at), row);
  }
}
