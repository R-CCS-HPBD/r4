/**
 * The seq rules of the reducer (plan section 3.2): replay safety, gap →
 * stale → snapshot, unknown ops and kinds, malformed input (UX-C1).
 */

import { describe, expect, test } from "bun:test";

import {
  type SessionView,
  type ViewState,
  applyOp,
  applyOps,
  blockById,
  blockDisplayKind,
  emptyViewState,
  expectSnapshot,
  sessionView,
  staleSessions,
  taskDisplayKind,
  tasksOf,
  turnsOf,
} from "../../src/view";
import { SID, type RawOp, opsFor, session, snapshot, started } from "./helpers";

function view(state: ViewState): SessionView {
  return sessionView(state, SID) as SessionView;
}

/** snapshot(1), turn.open(2), block.add(3), block.patch(4), block.patch(5). */
function streamLog(): RawOp[] {
  const mk = opsFor();
  return [
    snapshot(mk),
    mk("turn.open", { turn: { id: "t1", user: "q" } }),
    mk("block.add", { block: { id: "b1", turnId: "t1", kind: "text" } }),
    mk("block.patch", { blockId: "b1", append: "one " }),
    mk("block.patch", { blockId: "b1", append: "two" }),
  ];
}

describe("replay safety", () => {
  test("a duplicate op returns the same state object", () => {
    const log = streamLog();
    const once = applyOps(emptyViewState(), log);
    expect(applyOp(once, log[4])).toBe(once);
    expect(blockById(view(once), "b1")?.body).toBe("one two");
  });

  test("replaying the whole log changes nothing", () => {
    const log = streamLog();
    const once = applyOps(emptyViewState(), log);
    expect(applyOps(once, log)).toBe(once);
  });

  test("an older op arriving late is ignored", () => {
    const log = streamLog();
    const state = applyOps(emptyViewState(), log);
    const late = { ...log[3], append: "LATE " };
    expect(applyOp(state, late)).toBe(state);
  });

  test("an older snapshot does not roll a live session back", () => {
    const log = streamLog();
    const state = applyOps(emptyViewState(), log);
    expect(applyOp(state, log[0])).toBe(state);
  });
});

describe("gap detection", () => {
  test("a skipped seq marks the session stale and applies nothing", () => {
    const log = streamLog();
    const state = applyOps(emptyViewState(), [log[0], log[1], log[2], log[4]]);
    const v = view(state);
    expect(v.stale).toBe(true);
    expect(v.lastSeq).toBe(3);
    expect(blockById(v, "b1")?.body).toBeUndefined();
    expect(staleSessions(state)).toEqual([SID]);
  });

  test("a stale session drops ops until a snapshot arrives", () => {
    const log = streamLog();
    const stale = applyOps(emptyViewState(), [log[0], log[1], log[4]]);
    const mk = opsFor();
    const after = applyOp(stale, { ...mk("turn.open", { turn: { id: "t9" } }), seq: 6 });
    expect(after).toBe(stale);
    expect(turnsOf(view(after)).map((t) => t.id)).toEqual(["t1"]);
  });

  test("a snapshot clears stale and the stream continues from its seq", () => {
    const log = streamLog();
    const stale = applyOps(emptyViewState(), [log[0], log[1], log[4]]);
    const mk = opsFor();
    const recovered = applyOps(stale, [
      { ...snapshot(mk, { session: session({ title: "recovered" }) }), seq: 9 },
      { ...mk("turn.open", { turn: { id: "t2", user: "next" } }), seq: 10 },
    ]);
    const v = view(recovered);
    expect(v.stale).toBe(false);
    expect(v.lastSeq).toBe(10);
    expect(v.session.title).toBe("recovered");
    expect(turnsOf(v).map((t) => t.id)).toEqual(["t2"]);
    expect(staleSessions(recovered)).toEqual([]);
  });

  // Review of UX-C1 (2026-11-24): a duplicate of the first snapshot used to
  // roll a stale session back to seq 1 and clear `stale`.
  test("a stale session ignores a snapshot that is not newer", () => {
    const mk = opsFor();
    const first = snapshot(mk);
    const opens = ["a", "b", "c", "d"].map((id) => mk("turn.open", { turn: { id } }));
    const stale = applyOps(emptyViewState(), [first, opens[0], opens[1], opens[3]]);
    expect(view(stale)).toMatchObject({ stale: true, lastSeq: 3 });
    expect(applyOp(stale, first)).toBe(stale);
    expect(applyOp(stale, { ...first, seq: 3 })).toBe(stale);
    expect(applyOps(stale, [first, ...opens])).toBe(stale);
    expect(staleSessions(stale)).toEqual([SID]);
    expect(turnsOf(view(stale)).map((t) => t.id)).toEqual(["a", "b"]);
  });

  test("after a gap, expectSnapshot lets a restarted stream start over", () => {
    const log = streamLog();
    const stale = applyOps(emptyViewState(), [log[0], log[1], log[4]]);
    const waiting = expectSnapshot(stale, SID);
    expect(view(waiting)).toMatchObject({ stale: true, lastSeq: 0 });
    expect(turnsOf(view(waiting)).map((t) => t.id)).toEqual(["t1"]);
    const mk = opsFor();
    const recovered = applyOp(waiting, snapshot(mk, { session: session({ title: "restarted" }) }));
    expect(view(recovered)).toMatchObject({ stale: false, lastSeq: 1 });
    expect(view(recovered).session.title).toBe("restarted");
  });

  test("a session first seen without a snapshot starts stale", () => {
    const mk = opsFor("s2");
    const state = applyOp(emptyViewState(), mk("turn.open", { turn: { id: "t1" } }));
    expect(staleSessions(state)).toEqual(["s2"]);
    expect(sessionView(state, "s2")?.turns.order).toEqual([]);
  });

  test("expectSnapshot lets a restarted stream start over at a lower seq", () => {
    const live = applyOps(emptyViewState(), streamLog());
    const waiting = expectSnapshot(live, SID);
    expect(staleSessions(waiting)).toEqual([SID]);
    expect(expectSnapshot(waiting, SID)).toBe(waiting);
    const mk = opsFor();
    const restarted = applyOps(waiting, [snapshot(mk), mk("turn.open", { turn: { id: "t5" } })]);
    expect(view(restarted)).toMatchObject({ stale: false, lastSeq: 2 });
    expect(expectSnapshot(emptyViewState(), "s9").order).toEqual(["s9"]);
  });

  test("sessions keep separate seq counters", () => {
    const a = opsFor("sa");
    const b = opsFor("sb");
    const state = applyOps(emptyViewState(), [
      snapshot(a, { session: session({ id: "sa" }) }),
      snapshot(b, { session: session({ id: "sb" }) }),
      a("turn.open", { turn: { id: "t1" } }),
      a("turn.open", { turn: { id: "t2" } }),
      b("turn.open", { turn: { id: "t1" } }),
    ]);
    expect(sessionView(state, "sa")).toMatchObject({ lastSeq: 3, stale: false });
    expect(sessionView(state, "sb")).toMatchObject({ lastSeq: 2, stale: false });
    expect(state.order).toEqual(["sa", "sb"]);
  });
});

describe("unknown and malformed input", () => {
  test("an unknown op is consumed without opening a gap", () => {
    const state = started((mk) => [mk("hologram.spin", { speed: 3 }), mk("turn.open", { turn: { id: "t1" } })]);
    expect(view(state)).toMatchObject({ lastSeq: 3, stale: false, dropped: 0 });
    expect(turnsOf(view(state)).length).toBe(1);
  });

  test("an op named like an Object.prototype member is an unknown op", () => {
    const state = started((mk) => [mk("constructor"), mk("toString")]);
    expect(view(state)).toMatchObject({ lastSeq: 3, stale: false, dropped: 0 });
  });

  test("unknown block and task kinds are kept and drawn as notices", () => {
    const state = started((mk) => [
      mk("turn.open", { turn: { id: "t1" } }),
      mk("block.add", { block: { id: "b1", turnId: "t1", kind: "hologram", summary: "3-D view" } }),
      mk("task.upsert", { task: { id: "k1", kind: "portal", title: "gate", state: "running" } }),
      mk("task.upsert", { task: { id: "k2" } }),
    ]);
    const block = blockById(view(state), "b1");
    expect(block?.kind).toBe("hologram");
    expect(blockDisplayKind(block ?? { kind: "" })).toBe("notice");
    expect(blockDisplayKind({ kind: "tool" })).toBe("tool");
    expect(tasksOf(view(state)).map(taskDisplayKind)).toEqual([null, null]);
    expect(taskDisplayKind({ kind: "job" })).toBe("job");
  });

  test("an op naming an unknown turn, block or ask is counted as dropped", () => {
    const state = started((mk) => [
      mk("block.add", { block: { id: "b1", turnId: "nope", kind: "text" } }),
      mk("block.patch", { blockId: "nope", append: "x" }),
      mk("block.close", { blockId: "nope", state: "ok" }),
      mk("turn.close", { turnId: "nope", status: "done" }),
      mk("ask.resolve", { askId: "nope" }),
    ]);
    expect(view(state)).toMatchObject({ lastSeq: 6, stale: false, dropped: 5 });
  });

  test("a malformed payload is dropped, not thrown", () => {
    const state = started((mk) => [
      mk("turn.open", {}),
      mk("turn.open", { turn: { id: "" } }),
      mk("block.add", { block: "text" }),
      mk("task.upsert", { task: [] }),
      mk("ask.open", { ask: { id: "a1" } }),
      mk("artifact.add", { artifact: null }),
      mk("session.patch", { patch: 7 }),
      mk("turn.open", { turn: { id: "t1" } }),
      mk("turn.close", { turnId: "t1", status: "running" }),
      mk("block.add", { block: { id: "b1", turnId: "t1", kind: "tool", state: "levitating" } }),
      mk("block.close", { blockId: "b1", state: "running" }),
      mk("block.patch", { blockId: "b1", patch: { state: "levitating" } }),
    ]);
    const v = view(state);
    expect(v.dropped).toBe(9);
    expect(v.lastSeq).toBe(13);
    expect(turnsOf(v)[0]?.status).toBe("running");
    expect(blockById(v, "b1")?.state).toBe("running");
  });

  test("input without a valid envelope leaves the state untouched", () => {
    const state = started(() => []);
    const base = { v: 1, sid: SID, seq: 2, at: 1, op: "turn.open", turn: { id: "t1" } };
    const bad = [null, 7, "op", [], { ...base, v: 2 }, { ...base, sid: "" }, { ...base, seq: 0 }, { ...base, seq: 2.5 }, { ...base, seq: "2" }, { ...base, at: "now" }, { ...base, op: 3 }];
    for (const input of bad) expect(applyOp(state, input)).toBe(state);
    expect(view(applyOp(state, base)).lastSeq).toBe(2);
  });

  test("a malformed snapshot is ignored and does not create a session", () => {
    const mk = opsFor();
    const state = applyOp(emptyViewState(), mk("session.snapshot", { session: "none" }));
    expect(state.order).toEqual([]);
  });

  test("a snapshot skips rows without an id and tolerates missing lists", () => {
    const mk = opsFor();
    const turn = { id: "t1", user: "q", status: "done", startedAt: 1, seq: 1, blocks: [{ kind: "text" }, { id: "b1", turnId: "t1", kind: "text", state: "ok", startedAt: 1, summary: "" }] };
    const state = applyOp(emptyViewState(), mk("session.snapshot", { session: session(), turns: [turn, { user: "no id" }, null], tasks: "none" }));
    const v = view(state);
    expect(turnsOf(v)[0]?.blocks.map((b) => b.id)).toEqual(["b1"]);
    expect(v.tasks.order).toEqual([]);
    expect(v.asks.order).toEqual([]);
  });

  test("a snapshot indexes a block whose id collides with Object.prototype", () => {
    const mk = opsFor();
    const block = { id: "__proto__", turnId: "t1", kind: "text", state: "running", startedAt: 1, summary: "" };
    const turn = { id: "t1", user: "q", status: "running", startedAt: 1, seq: 1, blocks: [block] };
    const state = applyOps(emptyViewState(), [
      snapshot(mk, { turns: [turn] }),
      mk("block.patch", { blockId: "__proto__", append: "streamed" }),
    ]);
    expect(blockById(view(state), "__proto__")?.body).toBe("streamed");
    expect(view(state).dropped).toBe(0);
  });

  test("ids that collide with Object.prototype are ordinary rows", () => {
    const state = started((mk) => [
      mk("turn.open", { turn: { id: "__proto__", user: "q" } }),
      mk("block.add", { block: { id: "constructor", turnId: "__proto__", kind: "text" } }),
      mk("block.patch", { blockId: "constructor", append: "ok" }),
      mk("block.patch", { blockId: "toString", append: "nope" }),
      mk("task.upsert", { task: { id: "__proto__", kind: "job", title: "j", state: "running" } }),
    ]);
    const v = view(state);
    expect(turnsOf(v).map((t) => t.id)).toEqual(["__proto__"]);
    expect(blockById(v, "constructor")?.body).toBe("ok");
    expect(blockById(v, "toString")).toBeUndefined();
    expect(v.dropped).toBe(1);
    expect(tasksOf(v).map((t) => t.id)).toEqual(["__proto__"]);
    expect(sessionView(state, "__proto__")).toBeUndefined();
  });
});
