/**
 * One small handler per op (plan section 3.2). A handler gets the session's
 * view and an op whose envelope the reducer already checked, and returns:
 *
 *   - a new view when the op changed something,
 *   - the same view when the op is a no-op (a turn opened twice by id),
 *   - null when the op cannot apply: it names an unknown turn, block or ask,
 *     or a field the op needs is missing or of the wrong type (an id, a
 *     block's kind, an end state, the `patch` object, an Ask's `options`).
 *     The reducer counts it in `dropped` and moves on.
 *
 * Payloads come off a wire, so every field a handler stores is picked by
 * name and by type (fields.ts, nouns.ts): a field of the wrong type is left
 * out and the rest of the op applies. `session.snapshot` builds its rows
 * through the same builders, so both paths store one shape.
 */

import { type Rec, isId, isRecord, merge, pick } from "./fields";
import {
  type Stamp,
  ASK_ANSWER,
  ASK_END_STATES,
  ASK_OPEN,
  ASK_ROW,
  BLOCK_END_STATES,
  BLOCK_FIELDS,
  BLOCK_ROW,
  BLOCK_SET,
  SESSION_PATCH,
  TURN_END_STATUSES,
  TURN_OPEN,
  TURN_ROW,
  artifactRow,
  askRow,
  blockRow,
  sessionRow,
  taskRow,
  turnRow,
  usageOf,
} from "./nouns";
import {
  type SessionView,
  type Table,
  emptyTable,
  tableGet,
  tableHas,
  tablePut,
} from "./state";
import {
  type Artifact,
  type ArtifactAddOp,
  type Ask,
  type AskOpenOp,
  type AskResolveOp,
  type Block,
  type BlockAddOp,
  type BlockCloseOp,
  type BlockPatchOp,
  type OpName,
  type SessionPatchOp,
  type SessionSnapshotOp,
  type Task,
  type TaskUpsertOp,
  type Turn,
  type TurnCloseOp,
  type TurnOpenOp,
  type ViewOp,
} from "./types";

export type Handled = SessionView | null;

// ── Blocks ──────────────────────────────────────────────────────────────────

function patchOf(patch: unknown): Rec {
  return isRecord(patch) ? patch : {};
}

function findBlock(view: SessionView, blockId: unknown): { turn: Turn; index: number } | null {
  if (!isId(blockId) || !Object.hasOwn(view.blockTurn, blockId)) return null;
  const turn = tableGet(view.turns, view.blockTurn[blockId] as string);
  if (!turn) return null;
  const index = turn.blocks.findIndex((block) => block.id === blockId);
  return index < 0 ? null : { turn, index };
}

function replaceBlock(view: SessionView, turn: Turn, index: number, block: Block): SessionView {
  const blocks = turn.blocks.slice();
  blocks[index] = block;
  return { ...view, turns: tablePut(view.turns, turn.id, { ...turn, blocks }) };
}

function blockAdd(view: SessionView, op: BlockAddOp): Handled {
  const input: unknown = op.block;
  const turn = isRecord(input) && isId(input.turnId) ? tableGet(view.turns, input.turnId) : undefined;
  if (!turn) return null;
  const block = blockRow(input, turn.id, op.at, BLOCK_SET);
  if (!block) return null;
  if (Object.hasOwn(view.blockTurn, block.id)) return view;
  return {
    ...view,
    turns: tablePut(view.turns, turn.id, { ...turn, blocks: [...turn.blocks, block] }),
    blockTurn: { ...view.blockTurn, [block.id]: turn.id },
  };
}

function appendedBody(block: Block, fields: Rec, append: unknown): Rec {
  if (typeof append !== "string" || append === "") return {};
  const base = typeof fields.body === "string" ? fields.body : (block.body ?? "");
  return { body: base + append };
}

function blockPatch(view: SessionView, op: BlockPatchOp): Handled {
  const found = findBlock(view, op.blockId);
  if (!found) return null;
  const block = found.turn.blocks[found.index] as Block;
  const fields = pick(patchOf(op.patch), BLOCK_SET);
  const next = merge(block, { ...fields, ...appendedBody(block, fields, op.append) });
  return replaceBlock(view, found.turn, found.index, next);
}

function blockClose(view: SessionView, op: BlockCloseOp): Handled {
  const found = findBlock(view, op.blockId);
  if (!found || !BLOCK_END_STATES.includes(op.state)) return null;
  const block = found.turn.blocks[found.index] as Block;
  const fields = pick(patchOf(op.patch), BLOCK_FIELDS);
  const next = merge(block, { ...fields, state: op.state, endedAt: op.at });
  return replaceBlock(view, found.turn, found.index, next);
}

// ── Turns ───────────────────────────────────────────────────────────────────

function turnOpen(view: SessionView, op: TurnOpenOp): Handled {
  const input: unknown = op.turn;
  if (!isRecord(input) || !isId(input.id)) return null;
  if (tableHas(view.turns, input.id)) return view;
  const turn = turnRow(input, op.sid, op, TURN_OPEN);
  return { ...view, turns: tablePut(view.turns, turn.id, turn) };
}

/** A block still running when its turn closes gets the turn's outcome, so no
 * spinner outlives the turn. A task block is the exception: the Task it
 * shows keeps running after the parent turn (plan section 2.5). */
function settleBlock(block: Block, status: string, at: number): Block {
  if (block.state !== "running" || block.kind === "task") return block;
  return { ...block, state: status === "done" ? "ok" : "stopped", endedAt: at };
}

function turnClose(view: SessionView, op: TurnCloseOp): Handled {
  const turn = isId(op.turnId) ? tableGet(view.turns, op.turnId) : undefined;
  if (!turn || !TURN_END_STATUSES.includes(op.status)) return null;
  if (turn.status !== "running") return view;
  const closed: Turn = {
    ...turn,
    status: op.status,
    endedAt: op.at,
    blocks: turn.blocks.map((block) => settleBlock(block, op.status, op.at)),
  };
  const usage = usageOf(op.usage);
  if (usage) closed.usage = usage;
  return { ...view, turns: tablePut(view.turns, turn.id, closed) };
}

// ── Tasks, asks, artifacts ──────────────────────────────────────────────────

function taskUpsert(view: SessionView, op: TaskUpsertOp): Handled {
  const input: unknown = op.task;
  if (!isRecord(input) || !isId(input.id)) return null;
  const task = taskRow(input, op.sid, tableGet(view.tasks, input.id), true);
  return { ...view, tasks: tablePut(view.tasks, task.id, task) };
}

function askOpen(view: SessionView, op: AskOpenOp): Handled {
  const input: unknown = op.ask;
  if (!isRecord(input) || !isId(input.id)) return null;
  const ask = askRow(input, op.sid, op.at, ASK_OPEN);
  if (!ask) return null;
  const current = tableGet(view.asks, ask.id);
  // Only this session's stable owner-backed plan may refresh or reopen;
  // every other duplicate Ask, including arbitrary plan ids, stays a no-op.
  const ownerPlan = current?.kind === "plan" && ask.kind === "plan" && ask.id === `plan:${op.sid}`;
  if (current && !ownerPlan) return view;
  return { ...view, asks: tablePut(view.asks, ask.id, ask) };
}

function askResolve(view: SessionView, op: AskResolveOp): Handled {
  const ask = isId(op.askId) ? tableGet(view.asks, op.askId) : undefined;
  const state = op.state ?? "answered";
  if (!ask || !ASK_END_STATES.includes(state)) return null;
  if (ask.state !== "open") return view;
  const resolved = merge(ask, { ...pick(op as unknown as Rec, ASK_ANSWER), state });
  return { ...view, asks: tablePut(view.asks, ask.id, resolved) };
}

function artifactAdd(view: SessionView, op: ArtifactAddOp): Handled {
  const input: unknown = op.artifact;
  if (!isRecord(input) || !isId(input.id)) return null;
  const artifact = artifactRow(input, op.sid);
  return { ...view, artifacts: tablePut(view.artifacts, artifact.id, artifact) };
}

// ── Session ─────────────────────────────────────────────────────────────────

function sessionPatch(view: SessionView, op: SessionPatchOp): Handled {
  if (!isRecord(op.patch)) return null;
  return { ...view, session: merge(view.session, pick(op.patch, SESSION_PATCH)) };
}

// ── Snapshot ────────────────────────────────────────────────────────────────

/** Rows of a snapshot list, each built by the noun's builder and keyed by
 * id. A row without an id, or one the builder rejects, is skipped; a
 * repeated id keeps the last row. */
function tableOf<T extends { id: string }>(rows: unknown, build: (row: Rec) => T | null): Table<T> {
  let table = emptyTable<T>();
  for (const row of Array.isArray(rows) ? rows : []) {
    const built = isRecord(row) && isId(row.id) ? build(row) : null;
    if (built) table = tablePut(table, built.id, built);
  }
  return table;
}

/** A snapshot turn: its blocks are built like any block and stamped with
 * the turn's id, whatever `turnId` the row carried. */
function snapshotTurn(row: Rec, sid: string, stamp: Stamp): Turn {
  const turn = turnRow(row, sid, stamp, TURN_ROW);
  const rows = Array.isArray(row.blocks) ? row.blocks : [];
  const blocks = rows.map((block) => blockRow(block, turn.id, stamp.at, BLOCK_ROW));
  return { ...turn, blocks: blocks.filter((block) => block !== null) };
}

/** Built with Object.fromEntries: a wire id such as `__proto__` must become
 * an own key, which a plain assignment would not give. */
function blockIndex(turns: Table<Turn>): Record<string, string> {
  const pairs = turns.order.flatMap((id) =>
    (turns.byId[id] as Turn).blocks.map((block): [string, string] => [block.id, id]),
  );
  return Object.fromEntries(pairs);
}

/** The whole session replaced by a snapshot, or null when it is malformed.
 * Every row goes through the builder its op handler uses (nouns.ts). */
export function fromSnapshot(op: SessionSnapshotOp): SessionView | null {
  const raw = op as unknown as Rec;
  if (!isRecord(raw.session)) return null;
  const turns = tableOf<Turn>(raw.turns, (row) => snapshotTurn(row, op.sid, op));
  return {
    session: sessionRow(raw.session, op.sid),
    lastSeq: op.seq,
    stale: false,
    dropped: 0,
    turns,
    blockTurn: blockIndex(turns),
    tasks: tableOf<Task>(raw.tasks, (row) => taskRow(row, op.sid, undefined, false)),
    asks: tableOf<Ask>(raw.asks, (row) => askRow(row, op.sid, op.at, ASK_ROW)),
    artifacts: tableOf<Artifact>(raw.artifacts, (row) => artifactRow(row, op.sid)),
  };
}

type Handler<Name extends OpName> = (view: SessionView, op: Extract<ViewOp, { op: Name }>) => Handled;

/** Every op except `session.snapshot`, which replaces the view (reducer.ts). */
export const HANDLERS: { [Name in Exclude<OpName, "session.snapshot">]: Handler<Name> } = {
  "session.patch": sessionPatch,
  "turn.open": turnOpen,
  "turn.close": turnClose,
  "block.add": blockAdd,
  "block.patch": blockPatch,
  "block.close": blockClose,
  "task.upsert": taskUpsert,
  "ask.open": askOpen,
  "ask.resolve": askResolve,
  "artifact.add": artifactAdd,
};
