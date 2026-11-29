/** Mounted plan gate: initialize's real raw snapshot → plan Ask → confirm_plan. */

import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { openAsks, turnsOf } from "../../../r4-console-core/src/view/index";
import { bridgeReplyError } from "../../src/bridge/wire";
import { Shell2App } from "../../src/shell2/app";
import type { SessionRuntime } from "../../src/shell2/state/runtime";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

type Setup = Awaited<ReturnType<typeof testRender>>;
type Rec = Record<string, unknown>;
const PENDING_REQUEST = "Refit every station and write the report";
const REVISED_REQUEST = "Use the local velocity table and refit the changed stations";

interface Mounted {
  setup: Setup;
  bridge: PlanBridge;
  runtime: SessionRuntime;
  frame: () => Promise<string[]>;
  done: () => void;
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

class PlanBridge extends FakeBridge {
  readonly timeouts: Array<{ method: string; timeoutMs: number | undefined }> = [];

  override request(method: string, params: Rec = {}, timeoutMs?: number): Promise<unknown> {
    this.timeouts.push({ method, timeoutMs });
    return super.request(method, params);
  }
}

function rawPlan(awaiting = true, pending: unknown = PENDING_REQUEST): Rec {
  return initResult({
    interaction_mode: "plan",
    plan_awaiting_confirmation: awaiting,
    plan_pending_request: pending,
  });
}

async function mount(): Promise<Mounted> {
  const bridge = new PlanBridge();
  bridge.initResult = rawPlan();
  let runtime: SessionRuntime | undefined;
  const setup = await testRender(
    () => <Shell2App bridge={bridge} onQuit={() => undefined} onRuntime={(made) => (runtime = made)} />,
    { width: 80, height: 24, exitOnCtrlC: false },
  );
  const frame = async (): Promise<string[]> => {
    await pause(60);
    await setup.renderOnce();
    return setup.captureCharFrame().split("\n").map((row) => row.trimEnd());
  };
  await frame();
  return { setup, bridge, runtime: runtime as SessionRuntime, frame, done: () => setup.renderer.destroy() };
}

function planRequests(bridge: FakeBridge) {
  return bridge.requests.filter((made) => made.method === "confirm_plan");
}

function messageRequests(bridge: FakeBridge) {
  return bridge.requests.filter((made) => made.method === "send_message");
}

function turnTimeouts(bridge: PlanBridge) {
  return bridge.timeouts.filter((made) => made.method === "send_message" || made.method === "confirm_plan");
}

describe("plan confirmation mounted from the raw initialize snapshot", () => {
  it("revision sends keep_planning, executes nothing, then accepts the next message", async () => {
    const app = await mount();
    try {
      const card = (await app.frame()).join("\n");
      expect(card).toContain("Plan awaiting confirmation");
      expect(card).toContain(PENDING_REQUEST);
      expect(card).toContain("keep planning — revise with the next message");
      expect(app.runtime.view().asks.byId["plan:fx-1"]?.options.map((option) => option.id)).toEqual([
        "execute_auto",
        "execute_ask",
        "keep_planning",
      ]);

      await app.setup.mockInput.typeText("3");
      await app.frame();
      expect(planRequests(app.bridge).map((made) => made.params)).toEqual([{ action: "keep_planning" }]);
      expect(messageRequests(app.bridge)).toEqual([]);
      expect(turnsOf(app.runtime.view())).toEqual([]);
      expect(app.runtime.busy()).toBe(true);

      // The real in-flight lock rejects a duplicate, including another action.
      expect(app.runtime.confirmPlan("execute_auto")).toBe(false);
      expect(planRequests(app.bridge)).toHaveLength(1);
      planRequests(app.bridge)[0]?.resolve({ response: "", state: rawPlan(false) });
      await settle();
      await app.frame();
      expect(app.runtime.busy()).toBe(false);
      expect(openAsks(app.runtime.view())).toEqual([]);
      expect(turnsOf(app.runtime.view())).toEqual([]);
      // The decision is stale now; it cannot be sent a second time.
      expect(app.runtime.confirmPlan("keep_planning")).toBe(false);
      expect(planRequests(app.bridge)).toHaveLength(1);

      await app.setup.mockInput.typeText("Use the local velocity table instead");
      app.setup.mockInput.pressEnter();
      await app.frame();
      expect(messageRequests(app.bridge).map((made) => made.params)).toEqual([
        { text: "Use the local velocity table instead" },
      ]);
      expect(planRequests(app.bridge)).toHaveLength(1);

      messageRequests(app.bridge)[0]?.resolve({
        response: "Revised plan ready",
        state: rawPlan(true, REVISED_REQUEST),
      });
      await settle();
      const revised = (await app.frame()).join("\n");
      expect(revised).toContain(REVISED_REQUEST);
      expect(openAsks(app.runtime.view())).toHaveLength(1);
      expect(app.runtime.view().asks.byId["plan:fx-1"]?.preview).toBe(REVISED_REQUEST);

      await app.setup.mockInput.typeText("2");
      await app.frame();
      expect(planRequests(app.bridge).map((made) => made.params)).toEqual([
        { action: "keep_planning" },
        { action: "execute_ask" },
      ]);
      expect(openAsks(app.runtime.view())).toEqual([]);
      expect(app.runtime.view().session.state).not.toBe("needs_you");
      expect(app.runtime.confirmPlan("execute_auto")).toBe(false);
      expect(planRequests(app.bridge)).toHaveLength(2);
      expect(turnTimeouts(app.bridge)).toEqual([
        { method: "confirm_plan", timeoutMs: 0 },
        { method: "send_message", timeoutMs: 0 },
        { method: "confirm_plan", timeoutMs: 0 },
      ]);

      app.bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "revised-plan-turn" } } });
      planRequests(app.bridge)[1]?.resolve({
        response: "Revised plan executed",
        state: rawPlan(false, ""),
      });
      await settle();
      await app.frame();
      expect(app.runtime.busy()).toBe(false);
      expect(openAsks(app.runtime.view())).toEqual([]);
      expect(app.runtime.view().turns.byId["revised-plan-turn"]?.status).toBe("done");
      expect(planRequests(app.bridge)).toHaveLength(2);
    } finally {
      app.done();
    }
  });

  it("execute_auto uses the turn lock, zero timeout, one exact RPC, and closes the plan lifecycle", async () => {
    const app = await mount();
    try {
      // Another session's Ask is never authority to confirm this session.
      expect(app.runtime.confirmPlan("execute_auto", "another-session")).toBe(false);
      expect(app.runtime.confirmPlan("approve" as never)).toBe(false);
      expect(planRequests(app.bridge)).toEqual([]);

      await app.setup.mockInput.typeText("1");
      await app.frame();
      expect(planRequests(app.bridge).map((made) => made.params)).toEqual([{ action: "execute_auto" }]);
      expect(messageRequests(app.bridge)).toEqual([]);
      expect(app.runtime.busy()).toBe(true);
      expect(openAsks(app.runtime.view())).toEqual([]);
      expect(app.runtime.view().session.state).not.toBe("needs_you");
      expect(app.runtime.confirmPlan("execute_ask")).toBe(false);
      expect(planRequests(app.bridge)).toHaveLength(1);
      expect(turnTimeouts(app.bridge)).toEqual([{ method: "confirm_plan", timeoutMs: 0 }]);
      expect(app.runtime.submit("queued until execution settles")).toBe("queued");
      expect(messageRequests(app.bridge)).toEqual([]);

      app.bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "plan-turn-1" } } });
      await app.frame();
      expect(app.runtime.view().turns.byId["plan-turn-1"]?.status).toBe("running");
      planRequests(app.bridge)[0]?.resolve({
        response: "Plan executed",
        state: initResult({ interaction_mode: "autopilot", plan_awaiting_confirmation: false, plan_pending_request: "" }),
      });
      await settle();
      await app.frame();
      // The queue moves only after the actual confirmation reply, never on the optimistic close.
      expect(messageRequests(app.bridge).map((made) => made.params)).toEqual([{ text: "queued until execution settles" }]);
      messageRequests(app.bridge)[0]?.resolve({
        response: "Follow-up done",
        state: initResult({ interaction_mode: "autopilot", plan_awaiting_confirmation: false, plan_pending_request: "" }),
      });
      await settle();
      await app.frame();
      expect(app.runtime.busy()).toBe(false);
      expect(openAsks(app.runtime.view())).toEqual([]);
      expect(app.runtime.view().turns.byId["plan-turn-1"]?.status).toBe("done");
      expect(app.runtime.view().session.mode).toBe("autopilot");
      expect(planRequests(app.bridge)).toHaveLength(1);
    } finally {
      app.done();
    }
  });

  it("before_turn failure leaves no answerable plan and cannot send a duplicate decision", async () => {
    const app = await mount();
    try {
      await app.setup.mockInput.typeText("2");
      await app.frame();
      expect(planRequests(app.bridge).map((made) => made.params)).toEqual([{ action: "execute_ask" }]);
      expect(turnTimeouts(app.bridge)).toEqual([{ method: "confirm_plan", timeoutMs: 0 }]);
      expect(openAsks(app.runtime.view())).toEqual([]);
      expect(app.runtime.confirmPlan("execute_auto")).toBe(false);

      planRequests(app.bridge)[0]?.reject(
        bridgeReplyError({
          error: {
            message: "a newer session revision exists",
            hint: "The new turn was not run.",
            data: { code: "session_conflict", stage: "before_turn", session_id: "fx-1" },
          },
        }),
      );
      await settle();
      await app.frame();
      expect(app.runtime.busy()).toBe(false);
      expect(openAsks(app.runtime.view())).toEqual([]);
      expect(app.runtime.view().asks.byId["plan:fx-1"]?.state).toBe("answered");
      expect(app.runtime.view().session.state).not.toBe("needs_you");
      expect(app.runtime.confirmPlan("execute_auto")).toBe(false);
      expect(planRequests(app.bridge)).toHaveLength(1);
      const turn = turnsOf(app.runtime.view())[0];
      expect(turn?.status).toBe("failed");
      expect(turn?.blocks.find((block) => block.kind === "error")?.body).toContain("The new turn was not run.");
    } finally {
      app.done();
    }
  });

  it("after_turn conflict cannot resurrect A or execute B until a fresh owner snapshot", async () => {
    const app = await mount();
    try {
      await app.setup.mockInput.typeText("1");
      await app.frame();
      app.bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "execute-A" } } });
      app.bridge.deliver({
        type: "tool_call_start",
        payload: { tool_call_id: "tool-A", name: "shell_exec", args_summary: "refit" },
      });
      planRequests(app.bridge)[0]?.reject(
        bridgeReplyError({
          error: {
            message: "another owner saved a newer session; do not send it again",
            hint: "Reload this session before continuing.",
            data: { code: "session_conflict", stage: "after_turn", session_id: "fx-1" },
          },
        }),
      );
      await settle();
      await app.frame();
      expect(app.runtime.busy()).toBe(false);
      expect(openAsks(app.runtime.view())).toEqual([]);
      expect(app.runtime.view().asks.byId["plan:fx-1"]?.state).toBe("answered");
      expect(app.runtime.view().session.state).not.toBe("needs_you");
      expect(app.runtime.confirmPlan("execute_auto")).toBe(false);
      expect(planRequests(app.bridge)).toHaveLength(1);
      const turn = app.runtime.view().turns.byId["execute-A"];
      expect(turn?.status).toBe("failed");
      expect(turn?.blocks.some((block) => block.kind === "tool")).toBe(true);
      const failure = turn?.blocks.find((block) => block.kind === "error");
      expect(failure?.summary).toBe("another owner saved a newer session; do not send it again");
      expect(failure?.body).toContain("session_conflict / after_turn");
      expect(failure?.body).toContain("Reload the session before another plan decision");

      app.bridge.emit("init_state", rawPlan(true, REVISED_REQUEST));
      await settle();
      await app.frame();
      expect(openAsks(app.runtime.view()).map((ask) => ask.preview)).toEqual([REVISED_REQUEST]);
      expect(app.runtime.view().turns.byId["execute-A"]).toBeUndefined();
      expect(planRequests(app.bridge)).toHaveLength(1);
    } finally {
      app.done();
    }
  });

  it("a failed reply after cancellation keeps the accepted execution closed", async () => {
    const app = await mount();
    try {
      await app.setup.mockInput.typeText("1");
      await app.frame();
      expect(openAsks(app.runtime.view())).toEqual([]);
      app.bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "cancel-plan" } } });
      app.bridge.deliver({ turn_stopped: {} });
      planRequests(app.bridge)[0]?.reject(
        bridgeReplyError({
          error: {
            message: "cancelled, then the save conflicted",
            data: { code: "session_conflict", stage: "after_turn" },
          },
        }),
      );
      await settle();
      await app.frame();
      expect(app.runtime.busy()).toBe(false);
      expect(openAsks(app.runtime.view())).toEqual([]);
      expect(app.runtime.view().session.state).not.toBe("needs_you");
      expect(app.runtime.view().turns.byId["cancel-plan"]?.status).toBe("stopped");
      expect(app.runtime.confirmPlan("execute_auto")).toBe(false);
      expect(planRequests(app.bridge)).toHaveLength(1);
    } finally {
      app.done();
    }
  });
});
