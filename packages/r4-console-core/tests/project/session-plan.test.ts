/** A pending plan in the real initialize snapshot is a native Ask. */

import { describe, expect, test } from "bun:test";
import { openAsks } from "../../src/view";
import { SID, replay, wire } from "./helpers";

const PENDING_REQUEST = "Refit every station, then write the report.\nKeep the input files unchanged.";
const PLAN_OPTIONS = [
  { id: "execute_auto", label: "accept — switch to autopilot and run" },
  { id: "execute_ask", label: "accept — switch to chat (manual approval) and run" },
  { id: "keep_planning", label: "keep planning — revise with the next message" },
];
const REVISED_REQUEST = "Use the local velocity table, then refit only the changed stations.";
const ASK_ID = `plan:${SID}`;

type Wire = ReturnType<typeof wire>;

function planState(awaiting: unknown, pending: unknown = PENDING_REQUEST, mode = "plan") {
  return {
    session: {
      id: SID,
      name: "fixture session",
      model: "fixture-model",
      interaction_mode: mode,
      plan_awaiting_confirmation: awaiting,
      plan_pending_request: pending,
    },
  };
}

function askOps(ops: ReturnType<typeof replay>["ops"]) {
  return ops.filter((op) => op.op === "ask.open" || op.op === "ask.resolve");
}

function revise(w: Wire, pending = REVISED_REQUEST) {
  const request = w.turn("Use the local velocity table instead", "revision-turn");
  w.ok(request, { response: "Revised plan ready", state: planState(true, pending) });
}

function planInit(awaiting: unknown = true, pending: unknown = PENDING_REQUEST) {
  const w = wire();
  w.init({ interaction_mode: "plan", plan_awaiting_confirmation: awaiting, plan_pending_request: pending });
  return w;
}

describe("session.snapshot plan Ask", () => {
  test("the raw pending-plan fields project one stable, answerable plan Ask", () => {
    const { ops, view } = replay(planInit().entries);
    expect(ops.map((op) => op.op)).toEqual(["session.snapshot"]);
    expect(view.asks.order).toEqual([`plan:${SID}`]);
    expect(view.asks.byId[`plan:${SID}`]).toMatchObject({
      id: `plan:${SID}`,
      sessionId: SID,
      kind: "plan",
      state: "open",
      prompt: "Plan awaiting confirmation",
      preview: PENDING_REQUEST,
      options: PLAN_OPTIONS,
      allowNote: false,
    });
    expect(openAsks(view)).toHaveLength(1);
    expect(view.session.state).toBe("needs_you");
  });

  test("an identical snapshot replaces the same Ask without extra projection ops", () => {
    const w = planInit();
    w.init({ interaction_mode: "plan", plan_awaiting_confirmation: true, plan_pending_request: PENDING_REQUEST });
    const { ops, view } = replay(w.entries);
    expect(ops.map((op) => op.op)).toEqual(["session.snapshot", "session.snapshot"]);
    expect(view.asks.order).toEqual([`plan:${SID}`]);
    expect(openAsks(view).map((ask) => ask.preview)).toEqual([PENDING_REQUEST]);
  });

  test("a no-plan snapshot clears the old Ask and never trusts a truthy flag", () => {
    const w = planInit();
    w.init({ interaction_mode: "plan", plan_awaiting_confirmation: false, plan_pending_request: "stale request" });
    const { ops, view } = replay(w.entries);
    expect(ops.map((op) => op.op)).toEqual(["session.snapshot", "session.snapshot"]);
    expect(view.asks.order).toEqual([]);
    expect(openAsks(view)).toEqual([]);

    const truthy = replay(planInit("true").entries).view;
    expect(truthy.asks.order).toEqual([]);
  });

  test("a pending plan with no request text has no fabricated preview", () => {
    const { view } = replay(planInit(true, null).entries);
    expect(view.asks.byId[`plan:${SID}`]?.prompt).toBe("Plan awaiting confirmation");
    expect(view.asks.byId[`plan:${SID}`]?.preview).toBeUndefined();
  });
});

describe("ordinary state-reply plan reconciliation", () => {
  test("leaving plan mode expires the pending plan and restores the run state", () => {
    const w = planInit();
    const request = w.request("set_interaction_mode", { mode: "autopilot" });
    w.ok(request, { mode: "autopilot", state: planState(false, "", "autopilot") });

    const { ops, view } = replay(w.entries);
    expect(view.session).toMatchObject({ mode: "autopilot", state: "idle" });
    expect(openAsks(view)).toEqual([]);
    expect(view.asks.byId[ASK_ID]).toMatchObject({ state: "expired" });
    expect(view.asks.byId[ASK_ID]?.answer).toBeUndefined();
    expect(askOps(ops)).toHaveLength(1);
    expect(askOps(ops)[0]).toMatchObject({ op: "ask.resolve", askId: ASK_ID, state: "expired" });
    expect(view.turns.order).toEqual([]);
  });

  test("a failed mode change preserves the mode and answerable plan", () => {
    const w = planInit();
    const request = w.request("set_interaction_mode", { mode: "autopilot" });
    w.fail(request, { message: "mode refused" });

    const { ops, view } = replay(w.entries);
    expect(view.session).toMatchObject({ mode: "plan", state: "needs_you" });
    expect(openAsks(view).map((ask) => ask.id)).toEqual([ASK_ID]);
    expect(askOps(ops)).toEqual([]);
    expect(view.turns.order).toEqual([]);
  });

  test("a partial reply without explicit plan facts cannot close the plan", () => {
    const w = planInit();
    const request = w.request("rename_session", { name: "renamed" });
    w.ok(request, { state: { session: { id: SID, name: "renamed", model: "fixture-model", interaction_mode: "plan" } } });

    const { ops, view } = replay(w.entries);
    expect(view.session).toMatchObject({ title: "renamed", mode: "plan", state: "needs_you" });
    expect(openAsks(view).map((ask) => ask.id)).toEqual([ASK_ID]);
    expect(askOps(ops)).toEqual([]);
  });
});

describe("turn-reply plan reconciliation", () => {
  test("keep_planning resolves the old Ask and the revised reply reopens its stable id", () => {
    const w = planInit();
    const decision = w.request("confirm_plan", { action: "keep_planning" });
    w.ok(decision, { response: "", state: planState(false, "") });
    revise(w);

    const { ops, view } = replay(w.entries);
    expect(askOps(ops).map((op) => op.op)).toEqual(["ask.resolve", "ask.open"]);
    expect(askOps(ops)[0]).toMatchObject({ askId: ASK_ID, answer: "keep_planning" });
    expect(askOps(ops)[1]).toMatchObject({ op: "ask.open", ask: { id: ASK_ID, preview: REVISED_REQUEST } });
    expect(openAsks(view)).toHaveLength(1);
    expect(view.asks.byId[ASK_ID]).toMatchObject({ state: "open", preview: REVISED_REQUEST });
    expect(view.asks.byId[ASK_ID]?.answer).toBeUndefined();
    expect(ops.map((op) => op.seq)).toEqual(ops.map((_op, index) => index + 1));
  });

  test("a send_message reply can create, retain, update and close the plan Ask", () => {
    const w = planInit(false, "");
    revise(w, PENDING_REQUEST);
    const same = w.turn("Keep that draft", "same-plan-turn");
    w.ok(same, { response: "Same draft", state: planState(true, PENDING_REQUEST) });
    const replacement = w.turn("Replace the draft", "replacement-turn");
    w.ok(replacement, { response: "Replacement", state: planState(true, REVISED_REQUEST) });
    const execute = w.turn("yes", "natural-execution-turn");
    w.ok(execute, { response: "Executed", state: planState(false, "", "autopilot") });

    const { ops, view } = replay(w.entries);
    expect(askOps(ops).map((op) => op.op)).toEqual(["ask.open", "ask.open", "ask.resolve"]);
    expect(askOps(ops)[0]).toMatchObject({ ask: { preview: PENDING_REQUEST } });
    expect(askOps(ops)[1]).toMatchObject({ ask: { preview: REVISED_REQUEST } });
    expect(openAsks(view)).toEqual([]);
    expect(view.asks.byId[ASK_ID]?.state).not.toBe("open");
  });

  test("an accepted decision closes answerability on the request, with no second resolve", () => {
    const w = planInit();
    const decision = w.request("confirm_plan", { action: "execute_auto" });
    const beforeReply = replay(w.entries);
    expect(openAsks(beforeReply.view)).toEqual([]);
    expect(beforeReply.view.asks.byId[ASK_ID]).toMatchObject({ state: "answered", answer: "execute_auto" });

    w.event("turn_opened", "", { turn_id: "execute-turn" });
    w.ok(decision, { response: "Executed", state: planState(false, "", "autopilot") });
    const { ops, view } = replay(w.entries);
    expect(askOps(ops).map((op) => op.op)).toEqual(["ask.resolve"]);
    expect(openAsks(view)).toEqual([]);
    expect(view.turns.byId["execute-turn"]?.status).toBe("done");
  });

  test("after_turn failure leaves A resolved and only B's fresh snapshot can offer a plan", () => {
    const w = planInit();
    const decision = w.request("confirm_plan", { action: "execute_auto" });
    w.event("turn_opened", "", { turn_id: "execute-turn" });
    w.fail(decision, {
      message: "another owner saved a newer session; do not send it again",
      hint: "Reload this session before continuing.",
      data: { code: "session_conflict", stage: "after_turn", session_id: SID },
      state: planState(true, PENDING_REQUEST),
    });

    const failed = replay(w.entries);
    expect(askOps(failed.ops).map((op) => op.op)).toEqual(["ask.resolve"]);
    expect(openAsks(failed.view)).toEqual([]);
    expect(failed.view.asks.byId[ASK_ID]).toMatchObject({ state: "answered", answer: "execute_auto" });
    expect(failed.view.session.state).not.toBe("needs_you");
    expect(failed.view.turns.byId["execute-turn"]?.status).toBe("failed");
    const failure = failed.view.turns.byId["execute-turn"]?.blocks.find((block) => block.kind === "error");
    expect(failure?.summary).toBe("another owner saved a newer session; do not send it again");
    expect(failure?.body).toContain("Reload this session before continuing.");
    expect(failure?.body).toContain("session_conflict / after_turn");
    expect(failure?.body).toContain("Reload the session before another plan decision");

    w.init({ interaction_mode: "plan", plan_awaiting_confirmation: true, plan_pending_request: REVISED_REQUEST });
    const fresh = replay(w.entries);
    expect(askOps(fresh.ops).map((op) => op.op)).toEqual(["ask.resolve"]);
    expect(openAsks(fresh.view).map((ask) => ask.preview)).toEqual([REVISED_REQUEST]);
    expect(fresh.ops.at(-1)).toMatchObject({ op: "session.snapshot", asks: [{ id: ASK_ID, preview: REVISED_REQUEST }] });
  });

  test("before_turn failure needs a fresh owner snapshot even for the same pending request", () => {
    const w = planInit();
    const decision = w.request("confirm_plan", { action: "execute_ask" });
    w.fail(decision, {
      message: "a newer session revision exists",
      hint: "The new turn was not run.",
      data: { code: "session_conflict", stage: "before_turn", session_id: SID },
    });

    const failed = replay(w.entries);
    expect(askOps(failed.ops).map((op) => op.op)).toEqual(["ask.resolve"]);
    expect(openAsks(failed.view)).toEqual([]);
    expect(failed.view.asks.byId[ASK_ID]?.state).toBe("answered");
    expect(failed.view.session.state).not.toBe("needs_you");
    expect(failed.view.turns.order).toHaveLength(1);
    const turn = failed.view.turns.byId[failed.view.turns.order[0] as string];
    expect(turn?.status).toBe("failed");
    expect(turn?.blocks.find((block) => block.kind === "error")?.body).toContain("The new turn was not run.");

    w.init({ interaction_mode: "plan", plan_awaiting_confirmation: true, plan_pending_request: PENDING_REQUEST });
    const fresh = replay(w.entries);
    expect(askOps(fresh.ops).map((op) => op.op)).toEqual(["ask.resolve"]);
    expect(openAsks(fresh.view).map((ask) => ask.preview)).toEqual([PENDING_REQUEST]);
    expect(fresh.ops.at(-1)).toMatchObject({ op: "session.snapshot", asks: [{ id: ASK_ID, preview: PENDING_REQUEST }] });
  });

  test("an ordinary old-state reply cannot reopen A after failed execution", () => {
    const w = planInit();
    const decision = w.request("confirm_plan", { action: "execute_ask" });
    w.fail(decision, {
      message: "a newer session revision exists",
      hint: "The new turn was not run.",
      data: { code: "session_conflict", stage: "before_turn", session_id: SID },
    });
    const oldState = w.request("get_state");
    w.ok(oldState, { state: planState(true) });

    const failed = replay(w.entries);
    expect(openAsks(failed.view)).toEqual([]);
    expect(failed.view.session.state).not.toBe("needs_you");
    expect(askOps(failed.ops).map((op) => op.op)).toEqual(["ask.resolve"]);

    w.init({ interaction_mode: "plan", plan_awaiting_confirmation: true, plan_pending_request: REVISED_REQUEST });
    const fresh = replay(w.entries);
    expect(openAsks(fresh.view).map((ask) => ask.preview)).toEqual([REVISED_REQUEST]);
  });

  test("a failed reply after cancellation never makes the accepted plan answerable", () => {
    const w = planInit();
    const decision = w.request("confirm_plan", { action: "execute_auto" });
    w.event("turn_opened", "", { turn_id: "cancel-plan-turn" });
    w.out({ turn_stopped: {} });
    w.fail(decision, {
      message: "cancelled, then the save conflicted",
      data: { code: "session_conflict", stage: "after_turn" },
    });

    const { ops, view } = replay(w.entries);
    expect(askOps(ops).map((op) => op.op)).toEqual(["ask.resolve"]);
    expect(openAsks(view)).toEqual([]);
    expect(view.session.state).not.toBe("needs_you");
    expect(view.turns.byId["cancel-plan-turn"]?.status).toBe("stopped");
  });

  test("a cancelled accepted turn restores the awaiting plan from the reply", () => {
    const w = planInit();
    const decision = w.request("confirm_plan", { action: "execute_ask" });
    w.event("turn_opened", "", { turn_id: "cancel-plan-turn" });
    w.event("turn_stopped");
    w.ok(decision, { cancelled: true, response: "(Generation stopped.)", state: planState(true) });

    const { ops, view } = replay(w.entries);
    expect(askOps(ops).map((op) => op.op)).toEqual(["ask.resolve", "ask.open"]);
    expect(view.turns.byId["cancel-plan-turn"]?.status).toBe("stopped");
    expect(openAsks(view)).toHaveLength(1);
    expect(view.asks.byId[ASK_ID]?.preview).toBe(PENDING_REQUEST);
  });
});

describe("session.snapshot RPC pairing", () => {
  for (const method of ["initialize", "load_session"] as const) {
    test(`${method} forgets requests from the replaced projection`, () => {
      const w = wire();
      w.init();
      const stale = w.request("send_message", { text: "stale" });
      w.event("turn_opened", "", { turn_id: "stale-turn" });
      const snapshot = w.request(method, method === "load_session" ? { session_id: SID } : {});
      w.ok(snapshot, {
        session: { id: SID, name: "snapshot", model: "snapshot-model", interaction_mode: "chat" },
        messages: [],
      });
      const beforeStaleReply = replay(w.entries);

      w.ok(stale, { response: "stale response" });
      const afterStaleReply = replay(w.entries);
      expect(afterStaleReply.ops).toHaveLength(beforeStaleReply.ops.length);
      expect(afterStaleReply.view.turns.byId).toEqual(beforeStaleReply.view.turns.byId);

      const fresh = w.turn("fresh", "fresh-turn");
      w.ok(fresh, { response: "fresh response" });
      const afterFreshReply = replay(w.entries);
      expect(afterFreshReply.view.turns.byId["fresh-turn"]).toMatchObject({ user: "fresh", status: "done" });
      expect(afterFreshReply.view.turns.byId["fresh-turn"]?.blocks[0]?.body).toBe("fresh response");
    });
  }
});
