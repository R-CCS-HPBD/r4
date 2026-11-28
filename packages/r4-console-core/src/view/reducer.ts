/**
 * The one reducer of the console view contract (plan section 3.2).
 *
 *   applyOp(state, op) -> state
 *
 * Rules, per session (`op.sid`):
 *
 *   1. Replay-safe: an op whose seq is not greater than the last applied one
 *      is ignored, a snapshot included and a stale session included, so a
 *      duplicate or a replayed log changes nothing.
 *   2. Gap: an op whose seq skips ahead marks the session stale. A stale
 *      session drops every op until a newer `session.snapshot` arrives; the
 *      client asks for one (selectors.staleSessions lists who needs it).
 *   3. A `session.snapshot` replaces the session. It applies when its seq is
 *      greater than the last applied one, which is 0 for an unknown session
 *      and after `expectSnapshot`. The snapshot that repairs a gap is always
 *      newer: the op that showed the gap had a greater seq already.
 *   4. A session first seen through any other op starts stale: only a
 *      snapshot can start a session.
 *   5. An unknown op name is consumed (its seq counts) and changes nothing
 *      else, so a newer emitter does not open a false gap.
 *   6. An op of another contract version, or without a valid envelope
 *      (a positive integer seq, a finite `at`), is ignored entirely.
 *
 * The function never mutates its input and returns the same state object
 * when nothing changed.
 */

import { type Handled, HANDLERS, fromSnapshot } from "./handlers";
import {
  type SessionView,
  type ViewState,
  getSessionView,
  putSessionView,
  staleSessionView,
} from "./state";
import { type OpBase, type SessionSnapshotOp, VIEW_VERSION } from "./types";

type Envelope = OpBase & { op: string };

function isSeq(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

/** The op when its envelope is valid for this contract version, else null. */
function envelope(input: unknown): Envelope | null {
  if (typeof input !== "object" || input === null) return null;
  const op = input as Partial<Envelope>;
  if (op.v !== VIEW_VERSION || typeof op.op !== "string") return null;
  if (typeof op.sid !== "string" || op.sid === "") return null;
  if (!isSeq(op.seq) || !Number.isFinite(op.at)) return null;
  return op as Envelope;
}

function applySnapshot(view: SessionView | undefined, op: Envelope): SessionView | undefined {
  if (view && op.seq <= view.lastSeq) return view;
  return fromSnapshot(op as SessionSnapshotOp) ?? view;
}

function handle(view: SessionView, op: Envelope): Handled {
  if (!Object.hasOwn(HANDLERS, op.op)) return view;
  const handler = HANDLERS[op.op as keyof typeof HANDLERS] as (v: SessionView, o: Envelope) => Handled;
  return handler(view, op);
}

function applyToSession(view: SessionView | undefined, op: Envelope): SessionView | undefined {
  if (op.op === "session.snapshot") return applySnapshot(view, op);
  if (!view) return staleSessionView(op.sid);
  if (view.stale || op.seq <= view.lastSeq) return view;
  if (op.seq > view.lastSeq + 1) return { ...view, stale: true };
  const handled = handle(view, op);
  if (handled === null) return { ...view, lastSeq: op.seq, dropped: view.dropped + 1 };
  return { ...handled, lastSeq: op.seq };
}

/** Fold one op into the state. `input` is whatever came off the wire. */
export function applyOp(state: ViewState, input: unknown): ViewState {
  const op = envelope(input);
  if (!op) return state;
  const before = getSessionView(state, op.sid);
  const after = applyToSession(before, op);
  if (!after || after === before) return state;
  return putSessionView(state, op.sid, after);
}

export function applyOps(state: ViewState, ops: Iterable<unknown>): ViewState {
  let next = state;
  for (const op of ops) next = applyOp(next, op);
  return next;
}

/** Start the session over at seq 0: stale, so the next snapshot applies
 * whatever its seq. The rows stay on screen until that snapshot replaces
 * them. A client calls this when it opens a stream it does not resume (a
 * new connection, a restarted emitter whose seq starts over). A gap alone
 * does not do this: after a gap only a newer snapshot applies. */
export function expectSnapshot(state: ViewState, sid: string): ViewState {
  const known = getSessionView(state, sid);
  if (known?.stale && known.lastSeq === 0) return state;
  return putSessionView(state, sid, { ...(known ?? staleSessionView(sid)), stale: true, lastSeq: 0 });
}
