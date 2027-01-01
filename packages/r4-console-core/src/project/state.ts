/**
 * The projection state: what `project()` remembers between two bridge lines
 * (plan section 3.4, phase 1). One Projection follows one bridge process;
 * it holds no view rows, only the pairing facts the wire leaves out: which
 * turn is open, which block a tool call id belongs to, which Ask waits.
 *
 * Mutable on purpose. `project()` changes it in place and returns the ops;
 * the reducer (src/view) is the pure half.
 */

import { type Rec, isRecord } from "../view/fields";
import type { SessionRunState, ViewOp } from "../view/types";

/** One line of the bridge's JSONL wire with its direction and its time.
 * `dir: "out"` is what the bridge wrote, `"in"` what the console sent. */
export interface WireEntry {
  /** Epoch milliseconds: when the console read or wrote the line. */
  at: number;
  dir: "in" | "out";
  line: Rec;
}

/** A tool call that has no result yet. */
export interface OpenTool {
  /** Empty while the call has no block (see `shown`). */
  blockId: string;
  callId: string;
  name: string;
  primaryArg: string;
  /** The arguments as display text (`argsTextOf`); "" when none was announced. */
  args: string;
  /** False for a call another block stands for (a spawn, a question):
   * its tool block is added only if the call fails. */
  shown: boolean;
  /** A `todo_write` call whose list became the turn's plan block
   * (`todos.ts`): it keeps no tool row of its own. */
  replaced?: boolean;
}

export interface UsageTrack {
  baseTokens: number;
  baseCost: number;
  tokens: number;
  cost: number;
  priced: boolean;
}

/** One model round of the open turn (`response_start`): what the turn's
 * usage reports per round (view contract `TurnRound`; parity row G06). */
export interface RoundTrack {
  startedAt: number;
  /** When the round's first token arrived; null before it. */
  firstAt: number | null;
  /** The turn's token count when the round began. */
  tokensAtStart: number;
}

/** A file the open turn edited (parity row G01): the unified diff the write
 * tool reported, two edits of one file joined. */
export interface EditTrack {
  path: string;
  diff: string;
}

/** What `project()` knows of the open turn beside its blocks (2026-12-24,
 * next-shell parity): reset by every `openTurn`, read when the turn closes. */
export interface TurnFacts {
  /** When the turn opened. */
  openedAt: number;
  /** When its first token arrived (text or thinking); null before it. */
  firstTokenAt: number | null;
  rounds: RoundTrack[];
  /** The files it edited, in the order of their first edit. */
  edits: EditTrack[];
  /** Its to-do block (`todos.ts`); null without one. */
  todoId: string | null;
  /** That to-do list still has an item that is not done. */
  todoOpen: boolean;
  /** A tool that changes state ran (the ghost gate's evidence). */
  changed: boolean;
  /** The answer text so far, cut to `ANSWER_KEEP` characters. */
  answer: string;
  /** The model the `cost` envelopes of the turn named; "" before one. */
  model: string;
}

export function newTurnFacts(at = 0): TurnFacts {
  return { openedAt: at, firstTokenAt: null, rounds: [], edits: [], todoId: null, todoOpen: false, changed: false, answer: "", model: "" };
}

/** One stream of turns: the session's own, or one sub-agent's event log. */
export interface Thread {
  /** Prefix of the turn ids this thread makes up when the wire names none. */
  key: string;
  /** Set for a sub-agent's thread: its turns carry `Turn.taskId`. */
  taskId?: string;
  turnNo: number;
  turnId: string | null;
  nextBlock: number;
  textId: string | null;
  thinkingId: string | null;
  contextId: string | null;
  contextParts: Record<string, string>;
  contextSummary: string;
  /** The body last sent for the context block; "" without one. */
  contextBody: string;
  /** The current round streamed text (a later `response_done` repeats it). */
  streamed: boolean;
  /** The current turn has a text block. */
  spoke: boolean;
  tools: OpenTool[];
  usage: UsageTrack | null;
  /** The open turn's facts; those of the last turn once it closed. */
  facts: TurnFacts;
}

export function newThread(key: string, taskId?: string): Thread {
  const thread: Thread = {
    key,
    turnNo: 0,
    turnId: null,
    nextBlock: 0,
    textId: null,
    thinkingId: null,
    contextId: null,
    contextParts: {},
    contextSummary: "",
    contextBody: "",
    streamed: false,
    spoke: false,
    tools: [],
    usage: null,
    facts: newTurnFacts(),
  };
  if (taskId) thread.taskId = taskId;
  return thread;
}

export interface PendingRequest {
  method: string;
  params: Rec;
  /** A slash command sent while a turn was in flight (review F3/F4,
   * 2026-12-04): its reply patches the session and never ends a turn. */
  aside?: boolean;
}

export interface TaskTrack {
  blockId: string | null;
  startedAt: number;
}

export interface AskTrack {
  blockId: string | null;
  /** The block is an `ask` block (closed by the answer), not a tool block. */
  own: boolean;
}

export interface ChildLog {
  thread: Thread;
  lastEventId: number;
  /** The sub-agent's task text: the user line of its first turn. */
  task: string;
}

/** The session fields `project()` keeps current, as last sent. */
export interface SentSession {
  title: string;
  model: string;
  mode: string;
  ctxPct: number;
  state: SessionRunState;
}

export interface Projection {
  /** The bridge session the ops belong to; null before `initialize` answers. */
  sid: string | null;
  /** The last `seq` emitted for `sid`. */
  seq: number;
  /** The last `seq` of every session this bridge has spoken for, by id: a
   * session that is loaded again keeps counting, so the reducer that still
   * holds it takes the new snapshot (reducer rules 1 and 3). */
  seqBySid: Record<string, number>;
  /** The ops of the line being projected. */
  out: ViewOp[];
  pending: Record<string, PendingRequest>;
  /** The user line of the turn request that has no turn yet. */
  pendingUser: string | null;
  /** `turn_stopped` closed the turn (or dropped the pending user line); its
   * RPC reply is still to come. Set once: the bridge repeats the line. */
  stopped: boolean;
  /** The last turn failed: the session shows `error` until the next one. */
  failed: boolean;
  main: Thread;
  children: Record<string, ChildLog>;
  /** Child session id → the Task (agent id) it belongs to. */
  taskOfChild: Record<string, string>;
  tasks: Record<string, TaskTrack>;
  asks: Record<string, AskTrack>;
  /** Approval request id → the arguments its control envelope carried. */
  approvalArgs: Record<string, Rec>;
  /** So a `session.patch` carries only a change. */
  sent: SentSession;
  /** `usage.summary` of the last state reply: the base of a turn's in/out split. */
  usageBase: { tokIn: number; tokOut: number } | null;
  /** Lines of a type this module does not know, by `family:type`. */
  unknown: Record<string, number>;
}

export const MAIN_KEY = "turn-";

export function createProjection(): Projection {
  return {
    sid: null,
    seq: 0,
    // No prototype: session ids come off the wire.
    seqBySid: Object.create(null) as Record<string, number>,
    out: [],
    pending: {},
    pendingUser: null,
    stopped: false,
    failed: false,
    main: newThread(MAIN_KEY),
    children: Object.create(null) as Record<string, ChildLog>,
    taskOfChild: Object.create(null) as Record<string, string>,
    tasks: Object.create(null) as Record<string, TaskTrack>,
    asks: {},
    approvalArgs: Object.create(null) as Record<string, Rec>,
    sent: { title: "", model: "", mode: "chat", ctxPct: 0, state: "idle" },
    usageBase: null,
    unknown: {},
  };
}

// ── Reading wire values ─────────────────────────────────────────────────────

export function rec(value: unknown): Rec {
  return isRecord(value) ? value : {};
}

export function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** A wire id (a string or a number) as a string; "" when it is neither. */
export function wireId(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return text(value);
}

export function firstLine(value: string): string {
  return (value.split("\n")[0] as string).trim();
}

/** Own-key lookup: ids come off the wire (`__proto__` is an ordinary id). */
export function own<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

// ── Writing ops ─────────────────────────────────────────────────────────────

/** Append one op for the session; nothing before the session is known. */
export function emit(p: Projection, at: number, op: string, fields: Rec): void {
  if (p.sid === null) return;
  p.seq += 1;
  p.out.push({ v: 1, sid: p.sid, seq: p.seq, at, op, ...fields } as unknown as ViewOp);
}

/** `session.patch` with the fields that differ from what was last sent. */
export function patchSession(p: Projection, at: number, fields: Partial<SentSession>): void {
  const sent = p.sent as unknown as Rec;
  const changed = Object.entries(fields).filter(([key, value]) => value !== undefined && sent[key] !== value);
  if (changed.length === 0) return;
  const patch = Object.fromEntries(changed);
  Object.assign(p.sent, patch);
  emit(p, at, "session.patch", { patch });
}

function runState(p: Projection): SessionRunState {
  if (Object.keys(p.asks).length > 0) return "needs_you";
  if (p.main.turnId !== null) return "working";
  return p.failed ? "error" : "idle";
}

/** Derive the session's run state from the open turn and the open Asks. */
export function syncRunState(p: Projection, at: number): void {
  patchSession(p, at, { state: runState(p) });
}

/** The next block id of the thread's open turn. */
export function blockId(thread: Thread, part = "b"): string {
  thread.nextBlock += 1;
  return `${thread.turnId}:${part}${thread.nextBlock}`;
}
