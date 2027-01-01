/**
 * A rewind keeps what the console already shows (2026-12-25).
 *
 * `session.truncate` answers the cut session's journal, and the journal has
 * no tool rows, files, citations, cost or end state: folding its snapshot
 * (`sessionReply`) turned every kept turn into its bare text with a `✓`, a
 * failed one included. The console still holds those turns. So the ops of
 * that one reply are rewritten here: the turns before the cut come from the
 * view, whole, and only the cut turn and the later ones go.
 *
 * Beside `project()`, not in it: `project()` knows no view, and the ops it
 * emits have a mirror in the bridge (`view_ops_*.py`). A client that has the
 * view calls `projectOver` in its place. Every other line, a rewind of
 * another session, and a cut at a turn the view does not have are exactly
 * `project()`.
 */

import { snapshotOf } from "../view/selectors";
import { type SessionView, tableHas } from "../view/state";
import type { SessionSnapshotOp, Task, Turn, ViewOp } from "../view/types";
import { project } from "./index";
import { type NoteTable, notesOf } from "./notes";
import { type ChildLog, type Projection, type TaskTrack, type WireEntry, own, text, wireId } from "./state";

/** The rows a snapshot makes up itself; the new snapshot has its own. */
const WINDOW = "history-window";
const QUEUE = "history-queue";

/** The turn a `session.truncate` reply cut at; undefined for another line. */
function cutTurn(p: Projection, entry: WireEntry): string | undefined {
  if (entry.dir !== "out" || entry.line.ok !== true) return undefined;
  const pending = own(p.pending, wireId(entry.line.id));
  if (pending?.method !== "session.truncate") return undefined;
  return text(pending.params.turn_id) || undefined;
}

// ── what stays ──────────────────────────────────────────────────────────────

/** Rows of a snapshot: what `snapshotOf` gives and `fromSnapshot` takes. */
type Kept = Pick<SessionSnapshotOp, "turns" | "tasks" | "asks" | "artifacts">;

const ENDED: ReadonlySet<string> = new Set(["done", "failed", "stopped"]);

/** The Tasks that go with the dropped turns: the ended sub-agents only they
 * started, and what is below those. A team-up, a run or a job is the
 * server's, and an agent that still runs is still there. */
function droppedTasks(tasks: readonly Task[], before: readonly Turn[], after: readonly Turn[]): Set<string> {
  const started = (turns: readonly Turn[]) => new Set(turns.flatMap((turn) => turn.blocks.map((block) => block.ref?.taskId)));
  const [keep, drop] = [started(before), started(after)];
  const gone = new Set(tasks.filter((task) => task.kind === "agent" && ENDED.has(task.state) && drop.has(task.id) && !keep.has(task.id)).map((task) => task.id));
  // Parents come before their children in the table.
  for (const task of tasks) if (task.parentId !== undefined && gone.has(task.parentId)) gone.add(task.id);
  return gone;
}

/** The part of the view before turn `cut`: a sub-agent's own turns stay or
 * go with its Task, wherever they stand. */
function keptRows(view: SessionView, cut: string, at: number): Kept {
  const { turns, tasks, asks, artifacts } = snapshotOf(view, at);
  const real = turns.filter((turn) => turn.id !== WINDOW && turn.id !== QUEUE);
  const own = real.filter((turn) => turn.taskId === undefined);
  const cutAt = own.findIndex((turn) => turn.id === cut);
  const gone = droppedTasks(tasks, own.slice(0, cutAt), own.slice(cutAt));
  const before = new Set(own.slice(0, cutAt).map((turn) => turn.id));
  const keptTurns = real.filter((turn) => (turn.taskId === undefined ? before.has(turn.id) : !gone.has(turn.taskId)));
  const ids = new Set(keptTurns.map((turn) => turn.id));
  const blocks = keptTurns.flatMap((turn) => turn.blocks);
  const blockIds = new Set(blocks.map((block) => block.id));
  const shown = new Set(blocks.map((block) => block.ref?.artifactId));
  return {
    turns: keptTurns,
    tasks: tasks.filter((task) => !gone.has(task.id)),
    // An open Ask has no waiter any more: the projection starts anew.
    asks: asks.filter((ask) => ask.state !== "open" && ask.blockId !== undefined && blockIds.has(ask.blockId)),
    artifacts: artifacts.filter((one) => shown.has(one.id) || (one.producedBy?.turnId !== undefined && ids.has(one.producedBy.turnId))),
  };
}

// ── the projection's memory of it ───────────────────────────────────────────

interface Memory {
  turnNo: number;
  notes: NoteTable;
  children: Record<string, ChildLog>;
  taskOfChild: Record<string, string>;
  tasks: Record<string, TaskTrack>;
}

function memoryOf(p: Projection): Memory {
  return { turnNo: p.main.turnNo, notes: { ...notesOf(p) }, children: p.children, taskOfChild: p.taskOfChild, tasks: p.tasks };
}

/** The sub-agents of the kept Tasks: their results may still arrive. */
function rememberChildren(p: Projection, memory: Memory, tasks: ReadonlySet<string>): void {
  for (const [child, taskId] of Object.entries(memory.taskOfChild)) {
    if (!tasks.has(taskId)) continue;
    p.taskOfChild[child] = taskId;
    const log = own(memory.children, child);
    if (log) p.children[child] = log;
  }
}

/** Give the projection back what it knew of the kept rows: the turn count
 * (a turn the wire does not name gets a new id), the notes, and the
 * sub-agents, whose results and follow-ups may still arrive. */
function remember(p: Projection, memory: Memory, kept: Kept): void {
  const tasks = new Set(kept.tasks.map((task) => task.id));
  const blocks = new Set(kept.turns.flatMap((turn) => turn.blocks.map((block) => block.id)));
  p.main.turnNo = memory.turnNo;
  for (const [id, track] of Object.entries(memory.tasks)) {
    if (!tasks.has(id)) continue;
    p.tasks[id] = track.blockId !== null && blocks.has(track.blockId) ? track : { ...track, blockId: null };
  }
  rememberChildren(p, memory, tasks);
  const notes = notesOf(p);
  for (const [key, blockId] of Object.entries(memory.notes)) if (blocks.has(blockId)) notes[key] = blockId;
}

/** The snapshot's own turn `id`, as a list. */
function madeUp(snapshot: SessionSnapshotOp, id: string): Turn[] {
  return snapshot.turns.filter((turn) => turn.id === id);
}

/** The snapshot with the kept rows in it. */
function merged(snapshot: SessionSnapshotOp, kept: Kept): SessionSnapshotOp {
  return {
    ...snapshot,
    turns: [...madeUp(snapshot, WINDOW), ...kept.turns, ...madeUp(snapshot, QUEUE)],
    tasks: kept.tasks,
    asks: [...kept.asks, ...snapshot.asks],
    artifacts: kept.artifacts,
  };
}

/** The ops after the snapshot say the session's notes again; a note that
 * stayed in the Thread is not said twice. The count of `seq` goes back with
 * the ops that are left out. */
function withoutRepeats(p: Projection, ops: ViewOp[], memory: Memory, kept: Kept): ViewOp[] {
  const blocks = new Set(kept.turns.flatMap((turn) => turn.blocks.map((block) => block.id)));
  const again = Object.keys(notesOf(p));
  if (again.length === 0 || !again.every((key) => blocks.has(own(memory.notes, key) ?? ""))) return ops;
  const [snapshot] = ops as [ViewOp];
  p.seq = snapshot.seq;
  return [snapshot];
}

/**
 * `project()` for a client that holds the session's view: the reply of a
 * rewind keeps the view's turns before the cut as they are.
 */
export function projectOver(p: Projection, entry: WireEntry, view: SessionView): ViewOp[] {
  const cut = cutTurn(p, entry);
  if (cut === undefined || view.session.id !== p.sid || !tableHas(view.turns, cut)) return project(p, entry);
  const memory = memoryOf(p);
  const ops = project(p, entry);
  const snapshot = ops[0];
  if (snapshot?.op !== "session.snapshot" || snapshot.sid !== view.session.id) return ops;
  const kept = keptRows(view, cut, entry.at);
  const out = withoutRepeats(p, [merged(snapshot, kept), ...ops.slice(1)], memory, kept);
  remember(p, memory, kept);
  return out;
}
