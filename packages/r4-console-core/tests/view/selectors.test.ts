/** Data selectors over the folded state (UX-C1). */

import { describe, expect, test } from "bun:test";

import {
  type SessionView,
  applyOps,
  emptyViewState,
  oldestOpenAsk,
  openAsks,
  runningTurn,
  sessionView,
  sessionViews,
  snapshotOf,
  taskChildren,
} from "../../src/view";
import { SID, opsFor, session, snapshot, started } from "./helpers";

const ASK = { kind: "approval", prompt: "run?", options: [{ id: "y", label: "Yes" }], allowNote: false };

describe("selectors", () => {
  test("runningTurn is the newest running turn of the thread asked for", () => {
    const state = started((mk) => [
      mk("turn.open", { turn: { id: "t1" } }),
      mk("turn.close", { turnId: "t1", status: "done" }),
      mk("turn.open", { turn: { id: "t2" } }),
      mk("turn.open", { turn: { id: "t3", taskId: "k1" } }),
    ]);
    const v = sessionView(state, SID) as SessionView;
    expect(runningTurn(v)?.id).toBe("t2");
    expect(runningTurn(v, "k1")?.id).toBe("t3");
    expect(runningTurn(v, "k2")).toBeUndefined();
  });

  test("taskChildren nests by parent and lifts an orphan to the top level", () => {
    const task = (id: string, parentId?: string) => ({ id, parentId, kind: "agent", title: id, state: "running" });
    const state = started((mk) => [
      mk("task.upsert", { task: task("team") }),
      mk("task.upsert", { task: task("reviewer", "team") }),
      mk("task.upsert", { task: task("writer", "team") }),
      mk("task.upsert", { task: task("orphan", "not-here") }),
    ]);
    const v = sessionView(state, SID) as SessionView;
    expect(taskChildren(v).map((t) => t.id)).toEqual(["team", "orphan"]);
    expect(taskChildren(v, "team").map((t) => t.id)).toEqual(["reviewer", "writer"]);
    expect(taskChildren(v, "writer")).toEqual([]);
  });

  test("openAsks lists only open Asks, oldest first", () => {
    const state = started((mk) => [
      mk("ask.open", { ask: { ...ASK, id: "a1" } }),
      mk("ask.open", { ask: { ...ASK, id: "a2" } }),
      mk("ask.open", { ask: { ...ASK, id: "a3" } }),
      mk("ask.resolve", { askId: "a1", answer: "y" }),
    ]);
    expect(openAsks(sessionView(state, SID) as SessionView).map((a) => a.id)).toEqual(["a2", "a3"]);
  });

  test("oldestOpenAsk looks across sessions", () => {
    const a = opsFor("sa");
    const b = opsFor("sb");
    const state = applyOps(emptyViewState(), [
      snapshot(a, { session: session({ id: "sa" }) }),
      snapshot(b, { session: session({ id: "sb" }) }),
      a("turn.open", { turn: { id: "t1" } }),
      a("ask.open", { ask: { ...ASK, id: "late" } }),
      b("ask.open", { ask: { ...ASK, id: "early" } }),
    ]);
    expect(oldestOpenAsk(state)).toMatchObject({ id: "early", sessionId: "sb" });
    expect(oldestOpenAsk(emptyViewState())).toBeUndefined();
    expect(sessionViews(state).map((v) => v.session.id)).toEqual(["sa", "sb"]);
  });

  test("snapshotOf is a session.snapshot op at the session's seq", () => {
    const state = started((mk) => [mk("turn.open", { turn: { id: "t1", user: "q" } })]);
    const op = snapshotOf(sessionView(state, SID) as SessionView, 99);
    expect(op).toMatchObject({ v: 1, sid: SID, seq: 2, at: 99, op: "session.snapshot" });
    expect(op.turns.map((t) => t.id)).toEqual(["t1"]);
  });
});
