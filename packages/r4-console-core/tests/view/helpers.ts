/** Shared builders for the view-contract tests. */

import { type Session, type ViewState, applyOps, emptyViewState } from "../../src/view";

export const SID = "s1";

export type RawOp = Record<string, unknown> & { sid: string; seq: number; op: string };

export function session(over: Partial<Session> = {}): Session {
  return {
    id: SID,
    project: "example",
    title: "fit residuals",
    venue: "local",
    model: "glm-5.3",
    mode: "chat",
    state: "idle",
    ctxPct: 0,
    detail: "full",
    ...over,
  };
}

/** An op factory for one session: seq counts up from 1, `at` is seq * 1000. */
export function opsFor(sid: string = SID) {
  let seq = 0;
  return (op: string, fields: Record<string, unknown> = {}): RawOp => {
    seq += 1;
    return { v: 1, sid, seq, at: seq * 1000, op, ...fields };
  };
}

export function snapshot(mk: ReturnType<typeof opsFor>, over: Record<string, unknown> = {}): RawOp {
  const base = { session: session(), turns: [], tasks: [], asks: [], artifacts: [] };
  return mk("session.snapshot", { ...base, ...over });
}

/** A session started by a snapshot, then `rest` applied. */
export function started(build: (mk: ReturnType<typeof opsFor>) => RawOp[]): ViewState {
  const mk = opsFor();
  return applyOps(emptyViewState(), [snapshot(mk), ...build(mk)]);
}

/** Freeze a value all the way down, so a mutation by the reducer throws. */
export function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

/** mulberry32: a small seeded generator, so a failing case can be replayed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pickOne<T>(rand: () => number, items: readonly T[]): T {
  return items[Math.floor(rand() * items.length)] as T;
}

const TURNS = ["t1", "t2", "t3", "t-missing"];
const BLOCKS = ["b1", "b2", "b3", "b4", "b-missing"];
const TASKS = ["k1", "k2", "k3"];
const ASKS = ["a1", "a2", "a-missing"];

type Gen = (rand: () => number) => [string, Record<string, unknown>];

/** One generator per op. Ids come from small pools, so the stream holds
 * repeats, references to rows that do not exist, and unknown kinds. */
const GENERATORS: Gen[] = [
  (r) => ["session.patch", { patch: { title: `title ${Math.floor(r() * 5)}`, ctxPct: Math.floor(r() * 100) } }],
  (r) => ["turn.open", { turn: { id: pickOne(r, TURNS), user: "hello", taskId: pickOne(r, [undefined, "k1"]) } }],
  (r) => ["turn.close", { turnId: pickOne(r, TURNS), status: pickOne(r, ["done", "failed", "stopped"]) }],
  (r) => ["block.add", { block: { id: pickOne(r, BLOCKS), turnId: pickOne(r, TURNS), kind: pickOne(r, ["text", "tool", "task", "hologram"]), summary: "row" } }],
  (r) => ["block.patch", { blockId: pickOne(r, BLOCKS), append: pickOne(r, ["a", "bc", ""]), patch: { summary: `s${Math.floor(r() * 3)}` } }],
  (r) => ["block.close", { blockId: pickOne(r, BLOCKS), state: pickOne(r, ["ok", "failed", "blocked", "stopped"]) }],
  (r) => ["task.upsert", { task: { id: pickOne(r, TASKS), kind: pickOne(r, ["agent", "job", "portal"]), title: "task", state: pickOne(r, ["running", "waiting", "done"]), parentId: pickOne(r, [undefined, null, "k1"]) } }],
  (r) => ["ask.open", { ask: { id: pickOne(r, ASKS), kind: "approval", prompt: "run?", options: [{ id: "y", label: "Yes" }], allowNote: true } }],
  (r) => ["ask.resolve", { askId: pickOne(r, ASKS), answer: "y", state: pickOne(r, [undefined, "expired"]) }],
  (r) => ["artifact.add", { artifact: { id: pickOne(r, ["f1", "f2"]), kind: "file", title: "out", ref: "out.png" } }],
  () => ["hologram.spin", { speed: 3 }],
];

/** A snapshot followed by `count` random ops with consecutive seq. */
export function randomLog(seed: number, count: number, sid: string = SID): RawOp[] {
  const rand = rng(seed);
  const mk = opsFor(sid);
  const log = [snapshot(mk, { session: session({ id: sid }) })];
  for (let i = 0; i < count; i += 1) {
    const [name, fields] = pickOne(rand, GENERATORS)(rand);
    log.push(mk(name, fields));
  }
  return log;
}
