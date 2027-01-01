/**
 * Every op of the view contract folds as plan section 3.2 says (UX-C1).
 */

import { describe, expect, test } from "bun:test";

import {
  type SessionView,
  type ViewState,
  OP_NAMES,
  applyOp,
  artifactsOf,
  askById,
  blockById,
  emptyViewState,
  sessionView,
  tasksOf,
  turnsOf,
} from "../../src/view";
import { HANDLERS } from "../../src/view/handlers";
import { SID, opsFor, session, snapshot, started } from "./helpers";

function view(state: ViewState): SessionView {
  return sessionView(state, SID) as SessionView;
}

describe("session ops", () => {
  test("session.snapshot gives the full session", () => {
    const mk = opsFor();
    const turn = { id: "t1", sessionId: SID, seq: 1, user: "hi", status: "done", startedAt: 5, blocks: [{ id: "b1", turnId: "t1", kind: "text", state: "ok", startedAt: 5, summary: "x" }] };
    const op = snapshot(mk, { session: session({ title: "from snapshot" }), turns: [turn], tasks: [{ id: "k1", kind: "job", title: "job", state: "running", steerable: false }] });
    const v = view(applyOp(emptyViewState(), op));
    expect(v.session.title).toBe("from snapshot");
    expect(v.lastSeq).toBe(1);
    expect(v.stale).toBe(false);
    expect(blockById(v, "b1")?.summary).toBe("x");
    expect(tasksOf(v)[0]).toMatchObject({ id: "k1", sessionId: SID });
  });

  test("session.patch changes only the patchable fields", () => {
    const state = started((mk) => [
      mk("session.patch", { patch: { title: "new", mode: "autopilot", ctxPct: 22, detail: "limited", id: "evil", project: "other" } }),
    ]);
    expect(view(state).session).toEqual(session({ title: "new", mode: "autopilot", ctxPct: 22, detail: "limited" }));
  });
});

describe("turn ops", () => {
  test("turn.open starts a running turn stamped with the op's seq and time", () => {
    const state = started((mk) => [mk("turn.open", { turn: { id: "t1", user: "fit the residuals", attachments: ["picks.csv"] } })]);
    expect(turnsOf(view(state))).toEqual([
      { id: "t1", sessionId: SID, seq: 2, user: "fit the residuals", attachments: ["picks.csv"], blocks: [], status: "running", startedAt: 2000 },
    ]);
  });

  test("a turn of a Task is listed under that Task, not under the session", () => {
    const state = started((mk) => [
      mk("turn.open", { turn: { id: "t1", user: "parent" } }),
      mk("turn.open", { turn: { id: "t2", taskId: "k1" } }),
    ]);
    expect(turnsOf(view(state)).map((t) => t.id)).toEqual(["t1"]);
    expect(turnsOf(view(state), "k1").map((t) => t.id)).toEqual(["t2"]);
  });

  test("turn.close records status, end time and usage", () => {
    const usage = { tokIn: 1200, tokOut: 300, cost: 0.012, cited: 1 };
    const state = started((mk) => [
      mk("turn.open", { turn: { id: "t1", user: "q" } }),
      mk("turn.close", { turnId: "t1", status: "done", usage }),
    ]);
    expect(turnsOf(view(state))[0]).toMatchObject({ status: "done", endedAt: 3000, usage });
  });

  test("turn.close settles running blocks but leaves a task block running", () => {
    const state = started((mk) => [
      mk("turn.open", { turn: { id: "t1", user: "q" } }),
      mk("block.add", { block: { id: "b1", turnId: "t1", kind: "text" } }),
      mk("block.add", { block: { id: "b2", turnId: "t1", kind: "task", ref: { taskId: "k1" } } }),
      mk("block.add", { block: { id: "b3", turnId: "t1", kind: "tool", state: "failed" } }),
      mk("turn.close", { turnId: "t1", status: "stopped" }),
    ]);
    const v = view(state);
    expect(blockById(v, "b1")).toMatchObject({ state: "stopped", endedAt: 6000 });
    expect(blockById(v, "b2")?.state).toBe("running");
    expect(blockById(v, "b3")?.state).toBe("failed");
  });

  test("a turn that closes done leaves its running blocks ok", () => {
    const state = started((mk) => [
      mk("turn.open", { turn: { id: "t1" } }),
      mk("block.add", { block: { id: "b1", turnId: "t1", kind: "text" } }),
      mk("turn.close", { turnId: "t1", status: "done" }),
    ]);
    expect(blockById(view(state), "b1")?.state).toBe("ok");
  });
});

describe("block ops", () => {
  const open = (mk: ReturnType<typeof opsFor>) => mk("turn.open", { turn: { id: "t1", user: "q" } });

  test("block.add appends in arrival order with the op's time", () => {
    const state = started((mk) => [
      open(mk),
      mk("block.add", { block: { id: "b1", turnId: "t1", kind: "thinking" } }),
      mk("block.add", { block: { id: "b2", turnId: "t1", kind: "tool", summary: "read_file", tool: { name: "read_file", primaryArg: "data/picks.csv" } } }),
    ]);
    const blocks = turnsOf(view(state))[0]?.blocks ?? [];
    expect(blocks.map((b) => b.id)).toEqual(["b1", "b2"]);
    expect(blocks[0]).toEqual({ id: "b1", turnId: "t1", kind: "thinking", state: "running", startedAt: 3000, summary: "" });
    expect(blocks[1]?.tool).toEqual({ name: "read_file", primaryArg: "data/picks.csv" });
  });

  test("block.patch streams text and updates the summary", () => {
    const state = started((mk) => [
      open(mk),
      mk("block.add", { block: { id: "b1", turnId: "t1", kind: "text" } }),
      mk("block.patch", { blockId: "b1", append: "I will look " }),
      mk("block.patch", { blockId: "b1", append: "at the data.", patch: { summary: "reply" } }),
    ]);
    expect(blockById(view(state), "b1")).toMatchObject({ body: "I will look at the data.", summary: "reply", state: "running" });
  });

  test("block.patch can replace the body and move the block to waiting", () => {
    const state = started((mk) => [
      open(mk),
      mk("block.add", { block: { id: "b1", turnId: "t1", kind: "tool", body: "old" } }),
      mk("block.patch", { blockId: "b1", patch: { body: "new", state: "waiting", ref: { askId: "a1" } } }),
    ]);
    expect(blockById(view(state), "b1")).toMatchObject({ body: "new", state: "waiting", ref: { askId: "a1" } });
  });

  test("block.close sets the final state, the end time and a typed error", () => {
    const state = started((mk) => [
      open(mk),
      mk("block.add", { block: { id: "b1", turnId: "t1", kind: "error" } }),
      mk("block.close", { blockId: "b1", state: "failed", patch: { summary: "model rate-limited (429)", error: { kind: "rate_limit", retryAfterS: 17 } } }),
    ]);
    expect(blockById(view(state), "b1")).toMatchObject({
      state: "failed",
      endedAt: 4000,
      summary: "model rate-limited (429)",
      error: { kind: "rate_limit", retryAfterS: 17 },
    });
  });
});

describe("task, ask and artifact ops", () => {
  test("task.upsert creates, then merges by id", () => {
    const state = started((mk) => [
      mk("task.upsert", { task: { id: "k1", kind: "teamup", title: "paper-review", state: "running", steerable: false } }),
      mk("task.upsert", { task: { id: "k2", parentId: "k1", kind: "role", title: "reviewer", state: "running", activity: "reading" } }),
      mk("task.upsert", { task: { id: "k2", state: "waiting", askId: "a1", progress: { n: 1, m: 4 } } }),
    ]);
    expect(tasksOf(view(state))).toEqual([
      { id: "k1", sessionId: SID, kind: "teamup", title: "paper-review", state: "running", steerable: false },
      { id: "k2", sessionId: SID, parentId: "k1", kind: "role", title: "reviewer", state: "waiting", steerable: false, activity: "reading", askId: "a1", progress: { n: 1, m: 4 } },
    ]);
  });

  test("task.upsert clears an optional field given as null and keeps required ones", () => {
    const state = started((mk) => [
      mk("task.upsert", { task: { id: "k1", kind: "agent", title: "reviewer", state: "waiting", askId: "a1" } }),
      mk("task.upsert", { task: { id: "k1", state: "running", askId: null, title: null } }),
    ]);
    const task = tasksOf(view(state))[0];
    expect(task).toEqual({ id: "k1", sessionId: SID, kind: "agent", title: "reviewer", state: "running", steerable: false });
  });

  test("ask.open opens an Ask; ask.resolve records answer and note", () => {
    const ask = { id: "a1", taskId: "k1", blockId: "b1", kind: "approval" as const, prompt: "Run this command?", preview: "$ python fit.py", options: [{ id: "once", label: "Yes, once" }, { id: "no", label: "No" }], allowNote: true };
    const opened = started((mk) => [mk("ask.open", { ask })]);
    expect(askById(view(opened), "a1")).toEqual({ ...ask, sessionId: SID, state: "open", openedAt: 2000 });

    const resolved = started((mk) => [mk("ask.open", { ask }), mk("ask.resolve", { askId: "a1", answer: "no", note: "use venv" })]);
    expect(askById(view(resolved), "a1")).toMatchObject({ state: "answered", answer: "no", note: "use venv" });
  });

  test("ask.resolve can expire an Ask, and a second resolve changes nothing", () => {
    const state = started((mk) => [
      mk("ask.open", { ask: { id: "a1", kind: "question", prompt: "Which model?", options: [], allowNote: false } }),
      mk("ask.resolve", { askId: "a1", state: "expired" }),
      mk("ask.resolve", { askId: "a1", answer: "late" }),
    ]);
    const ask = askById(view(state), "a1");
    expect(ask?.state).toBe("expired");
    expect(ask?.answer).toBeUndefined();
  });

  test("ask.resolve records that the user dismissed the Ask; the state stays expired", () => {
    const question = { id: "a1", kind: "question", prompt: "Which model?", options: [], allowNote: false };
    const state = started((mk) => [mk("ask.open", { ask: question }), mk("ask.resolve", { askId: "a1", state: "expired", dismissed: true })]);
    expect(askById(view(state), "a1")).toMatchObject({ state: "expired", dismissed: true });
    const ranOut = started((mk) => [mk("ask.open", { ask: question }), mk("ask.resolve", { askId: "a1", state: "expired", dismissed: "yes" })]);
    expect(askById(view(ranOut), "a1")?.dismissed).toBeUndefined();
  });

  test("artifact.add registers an Artifact once per id", () => {
    const artifact = { id: "f1", kind: "figure", title: "residuals.png", ref: "fit_out/residuals.png", producedBy: { turnId: "t1" } };
    const state = started((mk) => [mk("artifact.add", { artifact }), mk("artifact.add", { artifact: { ...artifact, title: "renamed.png" } })]);
    expect(artifactsOf(view(state))).toEqual([{ ...artifact, title: "renamed.png", sessionId: SID }]);
  });
});

describe("the handler table", () => {
  test("has exactly one handler per op, the snapshot aside", () => {
    const handled = [...Object.keys(HANDLERS), "session.snapshot"].sort();
    expect(handled).toEqual([...OP_NAMES].sort());
  });
});
