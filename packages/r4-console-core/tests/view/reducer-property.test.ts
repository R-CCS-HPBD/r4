/**
 * Property-style tests: random op streams from a seeded generator, so a
 * failing seed replays (UX-C1). Each property holds for every seed.
 */

import { describe, expect, test } from "bun:test";

import {
  type SessionView,
  type ViewState,
  applyOp,
  applyOps,
  emptyViewState,
  sessionView,
  snapshotOf,
  tableList,
} from "../../src/view";
import { SID, type RawOp, deepFreeze, randomLog, rng } from "./helpers";

const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);
const LENGTH = 80;

function fold(log: RawOp[]): ViewState {
  return applyOps(emptyViewState(), log);
}

function view(state: ViewState, sid: string = SID): SessionView {
  return sessionView(state, sid) as SessionView;
}

/** Each op delivered a random number of times (at least once), in order. */
function withDuplicates(log: RawOp[], seed: number): RawOp[] {
  const rand = rng(seed);
  return log.flatMap((op) => Array.from({ length: 1 + Math.floor(rand() * 3) }, () => op));
}

/** The log with one op after the snapshot lost, and at least one op after it. */
function lossyLog(log: RawOp[], seed: number): RawOp[] {
  const cut = 1 + Math.floor(rng(seed)() * (log.length - 2));
  return [...log.slice(0, cut), ...log.slice(cut + 1)];
}

/** Two logs merged in a random order that keeps each log's own order. */
function interleave(a: RawOp[], b: RawOp[], seed: number): RawOp[] {
  const rand = rng(seed);
  const out: RawOp[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const takeA = j >= b.length || (i < a.length && rand() < 0.5);
    out.push(takeA ? (a[i++] as RawOp) : (b[j++] as RawOp));
  }
  return out;
}

describe("for every random stream", () => {
  test.each(SEEDS)("seed %i: duplicate delivery gives the same state", (seed) => {
    const log = randomLog(seed, LENGTH);
    expect(fold(withDuplicates(log, seed))).toEqual(fold(log));
  });

  test.each(SEEDS)("seed %i: replaying the log is a no-op by identity", (seed) => {
    const log = randomLog(seed, LENGTH);
    const once = fold(log);
    expect(applyOps(once, log)).toBe(once);
  });

  test.each(SEEDS)("seed %i: the reducer never mutates its input", (seed) => {
    let state = deepFreeze(emptyViewState());
    for (const op of randomLog(seed, LENGTH)) state = deepFreeze(applyOp(state, deepFreeze(op)));
    expect(view(state).lastSeq).toBe(LENGTH + 1);
  });

  test.each(SEEDS)("seed %i: every op is consumed, none opens a gap", (seed) => {
    const v = view(fold(randomLog(seed, LENGTH)));
    expect(v.stale).toBe(false);
    expect(v.lastSeq).toBe(LENGTH + 1);
  });

  test.each(SEEDS)("seed %i: a lost op freezes the session at the prefix", (seed) => {
    const log = randomLog(seed, LENGTH);
    const cut = 1 + Math.floor(rng(seed)() * (LENGTH - 1));
    const lossy = fold([...log.slice(0, cut), ...log.slice(cut + 1)]);
    const prefix = fold(log.slice(0, cut));
    expect(view(lossy)).toEqual({ ...view(prefix), stale: true });
  });

  test.each(SEEDS)("seed %i: after a lost op, delivering the log again changes nothing", (seed) => {
    const log = randomLog(seed, LENGTH);
    const lossy = fold(lossyLog(log, seed));
    expect(view(lossy).stale).toBe(true);
    expect(applyOps(lossy, withDuplicates(log, seed))).toBe(lossy);
    expect(applyOps(lossy, lossyLog(log, seed))).toBe(lossy);
  });

  test.each(SEEDS)("seed %i: a snapshot of the full state repairs a lossy client", (seed) => {
    const log = randomLog(seed, LENGTH);
    const full = fold(log);
    const cut = 1 + Math.floor(rng(seed)() * (LENGTH - 1));
    const lossy = fold([...log.slice(0, cut), ...log.slice(cut + 1)]);
    const repaired = applyOp(lossy, snapshotOf(view(full), 0));
    expect(view(repaired)).toEqual({ ...view(full), dropped: 0 });
  });

  test.each(SEEDS)("seed %i: a snapshot starts a new client in the same state", (seed) => {
    const full = view(fold(randomLog(seed, LENGTH)));
    const fresh = view(applyOp(emptyViewState(), snapshotOf(full, 0)));
    expect(fresh).toEqual({ ...full, dropped: 0 });
  });

  test.each(SEEDS)("seed %i: two sessions fold independently of interleaving", (seed) => {
    const a = randomLog(seed, LENGTH, "sa");
    const b = randomLog(seed + 1000, LENGTH, "sb");
    const mixed = fold(interleave(a, b, seed));
    expect(view(mixed, "sa")).toEqual(view(fold(a), "sa"));
    expect(view(mixed, "sb")).toEqual(view(fold(b), "sb"));
  });

  test.each(SEEDS)("seed %i: the block index names the turn that holds each block", (seed) => {
    const v = view(fold(randomLog(seed, LENGTH)));
    const held = tableList(v.turns).flatMap((turn) => turn.blocks.map((block): [string, string] => [block.id, turn.id]));
    expect(Object.entries(v.blockTurn).sort()).toEqual(held.sort());
    expect(new Set(held.map(([id]) => id)).size).toBe(held.length);
  });

  test.each(SEEDS)("seed %i: a closed turn has no running block except task blocks", (seed) => {
    const v = view(fold(randomLog(seed, LENGTH)));
    const closed = tableList(v.turns).filter((turn) => turn.status !== "running");
    const spinning = closed.flatMap((turn) => turn.blocks.filter((b) => b.state === "running" && b.kind !== "task" && b.startedAt <= (turn.endedAt ?? 0)));
    expect(spinning).toEqual([]);
  });
});
