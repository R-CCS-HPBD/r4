/**
 * Wire input the contract does not allow (reducer rule 9; review of UX-C1,
 * 2026-11-24): a field of the wrong type never enters the state, an op that
 * lacks a field it needs is counted in `dropped`, and a `session.snapshot`
 * row is stored in the same shape as a row built op by op.
 */

import { describe, expect, test } from "bun:test";

import {
  type Block,
  type SessionView,
  type Task,
  type Turn,
  type ViewState,
  applyOp,
  artifactsOf,
  askById,
  blockById,
  emptyViewState,
  openAsks,
  placeholderSession,
  sessionView,
  tasksOf,
  turnsOf,
} from "../../src/view";
import { SID, type RawOp, opsFor, session, snapshot, started } from "./helpers";

type Mk = ReturnType<typeof opsFor>;

function view(state: ViewState): SessionView {
  return sessionView(state, SID) as SessionView;
}

const openTurn = (mk: Mk) => mk("turn.open", { turn: { id: "t1" } });
const addBlock = (mk: Mk) => mk("block.add", { block: { id: "b1", turnId: "t1", kind: "tool" } });
const OPTIONS = [{ id: "y", label: "Yes" }];
const BLOCK: Block = { id: "b1", turnId: "t1", kind: "tool", state: "running", startedAt: 3000, summary: "" };
const TURN: Turn = { id: "t1", sessionId: SID, seq: 2, user: "", blocks: [], status: "running", startedAt: 2000 };
const TASK: Task = { id: "k1", sessionId: SID, kind: "unknown", title: "k1", state: "queued", steerable: false };

/** One row per op: the ops after the snapshot, what to read, what is stored. */
const WRONG_TYPES: [string, (mk: Mk) => RawOp[], (v: SessionView) => unknown, unknown][] = [
  [
    "session.patch",
    (mk) => [mk("session.patch", { patch: { mode: 7, title: {}, ctxPct: "9", state: "dancing", detail: null, model: "glm-9" } })],
    (v) => v.session,
    session({ model: "glm-9" }),
  ],
  [
    "turn.open",
    (mk) => [mk("turn.open", { turn: { id: "t1", user: { x: 1 }, attachments: "nope", taskId: 5 } })],
    (v) => turnsOf(v),
    [TURN],
  ],
  [
    "turn.open with one bad attachment",
    (mk) => [mk("turn.open", { turn: { id: "t1", user: "q", attachments: ["a.csv", 5] } })],
    (v) => turnsOf(v),
    [{ ...TURN, user: "q" }],
  ],
  [
    "turn.close without numeric token counts",
    (mk) => [openTurn(mk), mk("turn.close", { turnId: "t1", status: "done", usage: { tokIn: "x", evil: { a: 1 } } })],
    (v) => turnsOf(v),
    [{ ...TURN, status: "done", endedAt: 3000 }],
  ],
  [
    "turn.close with extra usage keys",
    (mk) => [openTurn(mk), mk("turn.close", { turnId: "t1", status: "done", usage: { tokIn: 1, tokOut: 2, cost: "free", evil: {} } })],
    (v) => turnsOf(v)[0]?.usage,
    { tokIn: 1, tokOut: 2 },
  ],
  [
    "block.add",
    (mk) => [openTurn(mk), mk("block.add", { block: { ...BLOCK, state: 4, summary: 42, body: 1, tool: "notobj", error: { kind: "gremlins" }, ref: { taskId: 5, askId: "a1", extra: 1 } } })],
    (v) => blockById(v, "b1"),
    { ...BLOCK, ref: { askId: "a1" } },
  ],
  [
    "block.patch",
    (mk) => [openTurn(mk), addBlock(mk), mk("block.patch", { blockId: "b1", append: 9, patch: { summary: 42, tool: "notobj", body: [] } })],
    (v) => blockById(v, "b1"),
    BLOCK,
  ],
  [
    "block.patch with a half-typed tool",
    (mk) => [openTurn(mk), addBlock(mk), mk("block.patch", { blockId: "b1", patch: { tool: { name: "read", primaryArg: "a.csv", truncated: "yes", evil: 1 } } })],
    (v) => blockById(v, "b1")?.tool,
    { name: "read", primaryArg: "a.csv" },
  ],
  [
    "block.close",
    (mk) => [openTurn(mk), addBlock(mk), mk("block.close", { blockId: "b1", state: "failed", patch: { summary: null, error: { kind: "rate_limit", retryAfterS: "soon" } } })],
    (v) => blockById(v, "b1"),
    { ...BLOCK, state: "failed", endedAt: 4000, error: { kind: "rate_limit" } },
  ],
  [
    "task.upsert",
    (mk) => [mk("task.upsert", { task: { id: "k1", kind: 5, title: 7, state: "bogus", steerable: "yes", progress: "zz", startedAt: Number.NaN, external: { jobId: 1, venue: "rccs" } } })],
    (v) => tasksOf(v),
    [{ ...TASK, external: { venue: "rccs" } }],
  ],
  [
    "ask.open",
    (mk) => [mk("ask.open", { ask: { id: "a1", kind: 9, prompt: 3, preview: {}, taskId: "", options: OPTIONS, allowNote: "yes" } })],
    (v) => askById(v, "a1"),
    { id: "a1", sessionId: SID, kind: "question", prompt: "", options: OPTIONS, allowNote: false, state: "open", openedAt: 2000 },
  ],
  [
    "ask.resolve",
    (mk) => [mk("ask.open", { ask: { id: "a1", kind: "plan", prompt: "go?", options: OPTIONS } }), mk("ask.resolve", { askId: "a1", answer: { a: 1 }, note: 5 })],
    (v) => askById(v, "a1"),
    { id: "a1", sessionId: SID, kind: "plan", prompt: "go?", options: OPTIONS, allowNote: false, state: "answered", openedAt: 2000 },
  ],
  [
    "artifact.add",
    (mk) => [mk("artifact.add", { artifact: { id: "f1", kind: 5, title: {}, ref: [], producedBy: { turnId: 1, taskId: "k1", x: 1 }, evil: true } })],
    (v) => artifactsOf(v),
    [{ id: "f1", sessionId: SID, kind: "file", title: "f1", ref: "", producedBy: { taskId: "k1" } }],
  ],
];

describe("a field of the wrong type", () => {
  test.each(WRONG_TYPES)("%s: it is left out and the op still applies", (_name, build, read, stored) => {
    const v = view(started(build));
    expect(read(v)).toEqual(stored);
    expect(v.dropped).toBe(0);
    expect(v.stale).toBe(false);
  });

  test("an op that lacks a field it needs is counted as dropped", () => {
    const state = started((mk) => [
      openTurn(mk),
      mk("turn.open", { turn: { id: 7 } }),
      mk("block.add", { block: { id: "b1", turnId: "t1", kind: 5 } }),
      mk("block.add", { block: { id: "b1", turnId: 1, kind: "text" } }),
      mk("block.patch", { blockId: 7, append: "x" }),
      mk("turn.close", { turnId: "t1", status: 3 }),
      mk("task.upsert", { task: { id: {} } }),
      mk("ask.open", { ask: { id: "a1", options: [1, null, "x"] } }),
      mk("ask.open", { ask: { id: "a1", options: [{ id: "y" }] } }),
      mk("ask.open", { ask: { id: "a1", options: [{ id: "", label: "Yes" }] } }),
      mk("artifact.add", { artifact: { id: 5 } }),
    ]);
    const v = view(state);
    expect(v.dropped).toBe(10);
    expect(v.lastSeq).toBe(12);
    expect(turnsOf(v)).toEqual([TURN]);
    expect([v.tasks.order, v.asks.order, v.artifacts.order]).toEqual([[], [], []]);
  });

  test("an envelope whose time is not a finite number is ignored", () => {
    const state = started(() => []);
    const op = { v: 1, sid: SID, seq: 2, op: "turn.open", turn: { id: "t1" } };
    for (const at of [Number.NaN, Number.POSITIVE_INFINITY, null, undefined]) expect(applyOp(state, { ...op, at })).toBe(state);
    expect(turnsOf(view(applyOp(state, { ...op, at: 5 })))[0]?.startedAt).toBe(5);
  });
});

describe("a snapshot row is stored like a row built by ops", () => {
  function fromSnapshot(over: Record<string, unknown>): SessionView {
    return view(applyOp(emptyViewState(), snapshot(opsFor(), over)));
  }

  test("a null taskId leaves the turn in the session's own thread", () => {
    const v = fromSnapshot({ turns: [{ id: "t1", taskId: null, blocks: [], status: "running" }] });
    expect(turnsOf(v).map((turn) => turn.id)).toEqual(["t1"]);
    expect(Object.hasOwn(turnsOf(v)[0] ?? {}, "taskId")).toBe(false);
  });

  test("a row keeps only the fields the contract names", () => {
    const evil = { evil: { a: 1 }, sessionId: "other" };
    const v = fromSnapshot({
      session: { ...session(), ...evil },
      turns: [{ id: "t1", user: "q", status: "done", seq: 4, startedAt: 5, endedAt: 9, usage: { tokIn: 1, tokOut: 2, evil: 1 }, blocks: [{ ...BLOCK, turnId: "elsewhere", state: "ok", endedAt: 8, evil: 1 }], ...evil }],
      tasks: [{ id: "k1", kind: "job", title: "fit", state: "running", steerable: true, parentId: null, ...evil }],
      asks: [{ id: "a1", kind: "approval", prompt: "run?", options: [{ id: "y", label: "Yes", evil: 1 }], allowNote: true, state: "answered", answer: "y", openedAt: 7, ...evil }],
      artifacts: [{ id: "f1", kind: "figure", title: "out", ref: "out.png", ...evil }],
    });
    expect(v.session).toEqual(session());
    expect(turnsOf(v)).toEqual([
      { id: "t1", sessionId: SID, seq: 4, user: "q", status: "done", startedAt: 5, endedAt: 9, usage: { tokIn: 1, tokOut: 2 }, blocks: [{ ...BLOCK, state: "ok", endedAt: 8 }] },
    ]);
    expect(tasksOf(v)).toEqual([{ id: "k1", sessionId: SID, kind: "job", title: "fit", state: "running", steerable: true }]);
    expect(askById(v, "a1")).toEqual({ id: "a1", sessionId: SID, kind: "approval", prompt: "run?", options: OPTIONS, allowNote: true, state: "answered", answer: "y", openedAt: 7 });
    expect(artifactsOf(v)).toEqual([{ id: "f1", sessionId: SID, kind: "figure", title: "out", ref: "out.png" }]);
  });

  test("required fields that are missing or wrongly typed get their defaults", () => {
    const v = fromSnapshot({
      session: {},
      turns: [{ id: "t1", status: "levitating", seq: "4", blocks: [{ id: "b1", kind: "tool", state: 3, summary: null }] }],
      tasks: [{ id: "k1", kind: 5, title: null }],
      artifacts: [{ id: "f1" }],
    });
    expect(v.session).toEqual(placeholderSession(SID));
    expect(turnsOf(v)).toEqual([{ ...TURN, seq: 1, startedAt: 1000, blocks: [{ ...BLOCK, startedAt: 1000 }] }]);
    expect(tasksOf(v)).toEqual([TASK]);
    expect(artifactsOf(v)).toEqual([{ id: "f1", sessionId: SID, kind: "file", title: "f1", ref: "" }]);
  });

  test("an Ask without openedAt opens at the snapshot's time, so open Asks keep an order", () => {
    const ask = (id: string, openedAt?: number) => ({ id, kind: "question", prompt: id, options: [], allowNote: false, state: "open", openedAt });
    const v = fromSnapshot({ asks: [ask("q1"), ask("q0", 10), ask("q2")] });
    expect(openAsks(v).map((a) => [a.id, a.openedAt])).toEqual([["q0", 10], ["q1", 1000], ["q2", 1000]]);
  });

  test("an Ask whose options are not { id, label } rows is skipped", () => {
    const v = fromSnapshot({ asks: [{ id: "a1", options: [1] }, { id: "a2" }, { id: "a3", options: OPTIONS }] });
    expect(v.asks.order).toEqual(["a3"]);
  });
});
