/**
 * Data selectors over the folded view state. They answer "which rows", never
 * "which text": the row-text builders and `renderLines` are lane UX-R1
 * (src/render), the task tree and the attention summary lane UX-T1
 * (src/tasks). All of them are pure and read-only.
 */

import {
  type SessionView,
  type ViewState,
  getSessionView,
  tableGet,
  tableList,
} from "./state";
import {
  type Artifact,
  type Ask,
  type Block,
  type KnownBlockKind,
  type KnownTaskKind,
  type SessionSnapshotOp,
  type Task,
  type Turn,
  BLOCK_KINDS,
  TASK_KINDS,
  VIEW_VERSION,
} from "./types";

export function sessionView(state: ViewState, sid: string): SessionView | undefined {
  return getSessionView(state, sid);
}

/** Every session, in the order first seen. */
export function sessionViews(state: ViewState): SessionView[] {
  return state.order.map((sid) => state.sessions[sid] as SessionView);
}

/** Ids of the sessions that need a `session.snapshot` before they move again. */
export function staleSessions(state: ViewState): string[] {
  return sessionViews(state)
    .filter((view) => view.stale)
    .map((view) => view.session.id);
}

/** The turns of the session itself, or of one Task when `taskId` is given,
 * in the order they opened. */
export function turnsOf(view: SessionView, taskId?: string): Turn[] {
  return tableList(view.turns).filter((turn) => turn.taskId === taskId);
}

/** One prompt the user typed: what a rewind lists and cuts at. */
export interface UserTurn {
  id: string;
  text: string;
}

/** The session's own turns that a user line started, oldest first. A turn
 * with no user line (a note, an assistant-first history row) is left out. */
export function userTurns(view: SessionView): UserTurn[] {
  return turnsOf(view)
    .filter((turn) => turn.user.trim() !== "")
    .map((turn) => ({ id: turn.id, text: turn.user }));
}

/** The newest turn still running in that thread, if any. */
export function runningTurn(view: SessionView, taskId?: string): Turn | undefined {
  return turnsOf(view, taskId).findLast((turn) => turn.status === "running");
}

export function blockById(view: SessionView, blockId: string): Block | undefined {
  if (!Object.hasOwn(view.blockTurn, blockId)) return undefined;
  const turn = tableGet(view.turns, view.blockTurn[blockId] as string);
  return turn?.blocks.find((block) => block.id === blockId);
}

/** The kind a client draws: a kind it does not know is a dim notice row. */
export function blockDisplayKind(block: Pick<Block, "kind">): KnownBlockKind {
  const known = (BLOCK_KINDS as readonly string[]).includes(block.kind);
  return known ? (block.kind as KnownBlockKind) : "notice";
}

/** The Task kind when this client knows it, else null (draw a dim notice row). */
export function taskDisplayKind(task: Pick<Task, "kind">): KnownTaskKind | null {
  const known = (TASK_KINDS as readonly string[]).includes(task.kind);
  return known ? (task.kind as KnownTaskKind) : null;
}

export function tasksOf(view: SessionView): Task[] {
  return tableList(view.tasks);
}

/** Direct children of a Task; the top-level Tasks when `parentId` is omitted.
 * A Task whose parent is not in the session counts as top-level, so a row
 * that arrives before its parent is still drawn. */
export function taskChildren(view: SessionView, parentId?: string): Task[] {
  const parentOf = (task: Task) =>
    task.parentId !== undefined && tableGet(view.tasks, task.parentId) ? task.parentId : undefined;
  return tasksOf(view).filter((task) => parentOf(task) === parentId);
}

export function askById(view: SessionView, askId: string): Ask | undefined {
  return tableGet(view.asks, askId);
}

/** The open Asks of a session, oldest first. Open Asks are the one source
 * of "needs you"; `Task.askId` is a pointer the emitter keeps beside it. */
export function openAsks(view: SessionView): Ask[] {
  return tableList(view.asks)
    .filter((ask) => ask.state === "open")
    .sort((a, b) => a.openedAt - b.openedAt);
}

/** The oldest open Ask in any session (Ctrl+G); ties keep session order. */
export function oldestOpenAsk(state: ViewState): Ask | undefined {
  let oldest: Ask | undefined;
  for (const view of sessionViews(state)) {
    const first = openAsks(view)[0];
    if (first && (!oldest || first.openedAt < oldest.openedAt)) oldest = first;
  }
  return oldest;
}

export function artifactsOf(view: SessionView): Artifact[] {
  return tableList(view.artifacts);
}

/** The session as a `session.snapshot` op at its current seq: what a server
 * sends first on a stream and after a gap. Applying it to any state gives
 * back this session. */
export function snapshotOf(view: SessionView, at: number): SessionSnapshotOp {
  return {
    v: VIEW_VERSION,
    sid: view.session.id,
    seq: view.lastSeq,
    at,
    op: "session.snapshot",
    session: view.session,
    turns: tableList(view.turns),
    tasks: tasksOf(view),
    asks: tableList(view.asks),
    artifacts: artifactsOf(view),
  };
}
