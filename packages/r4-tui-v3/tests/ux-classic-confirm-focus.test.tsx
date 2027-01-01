/**
 * Classic console: a pending "Stop …? [y]" is answered only where it is
 * shown (UX review 2026-12-30, decisions D1 and D5; review of the fix for
 * tui-classic-rubric-05).
 *
 * Seen on the first fix: Ctrl+P, "stop endp", Enter printed the question in
 * the transcript while the composer kept the keys; typing "yes please"
 * then stopped the endpoint and left "es please" in the composer. The
 * question took the next key wherever the keyboard was and never lapsed.
 * The /workflow overlay still cancelled a run on one `c` and started one
 * on one `t`; the team overlay's `c` cancelled at once.
 */
import { describe, expect, it } from "bun:test";
import { actions, activeTab, setWorkspace, workspace } from "../src/stores";
import {
  CONFIRM_GUARD_MS,
  TYPED_ON_HINT,
  TYPING_HINT,
  answerConfirm,
  armConfirm,
  clearConfirm,
  pendingConfirm,
} from "../src/lib/confirm-action";
import { TYPING_GAP_MS, resetCardGuardForTests } from "../src/lib/card-guard";
import { retryHint, stopEndpointConfirm } from "../src/lib/space-shortcuts";
import { askArchiveSession } from "../src/lib/session-confirm";
import { setUmrsWorkflowStore } from "../src/stores/umrs-workflow";
import { setTeamsState } from "../src/stores/teams";
import { setCompanionBridgeForTests } from "../src/bridge/jsonl-client";
import type { UiEndpoint } from "../src/types";
import { installStabHarness, mountApp, settle, type Setup } from "./helpers/stab-focus-harness";

installStabHarness();

const ENDPOINT: UiEndpoint = {
  id: "fx-ep-1",
  model: "fx-endpoint-model",
  servedModelName: "fx-endpoint-model",
  sourceName: "src-a",
  status: "ready",
  url: "http://x",
  tier: "project",
  backend: "vllm",
  host: "h",
  port: 1,
  createdAt: "2026-12-30T00:00:00Z",
};

function recordStops(calls: string[], ok = true): void {
  actions.setDataSource({
    name: "recording",
    stopEndpoint: async (id: string) => {
      calls.push(`endpoint down ${id}`);
      return { ok, message: ok ? "stopped" : "pty fixture: not scripted" };
    },
  } as never);
}

async function typeText(setup: Setup, text: string): Promise<void> {
  for (const ch of text) {
    setup.mockInput.pressKey(ch);
    await settle(setup, 15);
  }
}

/** Ctrl+P, "stop endp", Enter: the palette's "Stop endpoint" command. */
async function stopFromPalette(setup: Setup): Promise<void> {
  setup.mockInput.pressKey("p", { ctrl: true });
  await settle(setup, 120);
  await typeText(setup, "stop endp");
  await settle(setup, 120);
  setup.mockInput.pressEnter();
  await settle(setup, 120);
}

async function appWithEndpoint(calls: string[], ok = true): Promise<Setup> {
  const setup = await mountApp(120, 40);
  recordStops(calls, ok);
  setWorkspace("endpoints", [ENDPOINT]);
  await settle(setup);
  return setup;
}

const draft = () => activeTab().chatDraft ?? "";

describe("a question armed from the palette is not answered by composer text", () => {
  it("opens the Infrastructure pane with the question and gives it the keys", async () => {
    const calls: string[] = [];
    const setup = await appWithEndpoint(calls);
    expect(workspace.paneView).toBeNull();
    await stopFromPalette(setup);
    expect(pendingConfirm()?.question).toBe("Stop endpoint fx-endpoint-model (fx-ep-1)?");
    expect(workspace.paneView).toBe("infrastructure");
    expect(workspace.paneFocus).toBe(true);
    const frame = setup.captureCharFrame().replace(/\s+/g, " ");
    expect(frame).toContain("[y] stop it");
    expect(calls).toEqual([]);
    setup.renderer.destroy();
  });

  it("'yes' typed straight after is not an answer; the question stays", async () => {
    const calls: string[] = [];
    const setup = await appWithEndpoint(calls);
    await stopFromPalette(setup);
    // Hold the guard open for the whole burst (the settles above took time).
    setWorkspace("paneConfirm", "guardUntil", Date.now() + CONFIRM_GUARD_MS);
    await typeText(setup, "yes");
    expect(calls).toEqual([]);
    expect(pendingConfirm()).not.toBeNull();
    // After the guard and a pause a deliberate y, typed where the question
    // is, answers.
    setWorkspace("paneConfirm", "guardUntil", Date.now() - 1);
    await settle(setup, TYPING_GAP_MS + 100);
    setup.mockInput.pressKey("y");
    await settle(setup, 150);
    expect(calls).toEqual(["endpoint down fx-ep-1"]);
    setup.renderer.destroy();
  });

  // Review round 2: "okay yes" at about 8 keys a second outlasted the 600 ms
  // guard; its `y` stopped the endpoint and its `s` asked again.
  it("a sentence that outlasts the guard is not an answer: it is kept, with a hint", async () => {
    resetCardGuardForTests();
    const calls: string[] = [];
    const setup = await appWithEndpoint(calls);
    await stopFromPalette(setup);
    const armedAt = Date.now();
    for (const ch of "okay yes") {
      setup.mockInput.pressKey(ch);
      await settle(setup, 100);
    }
    expect(Date.now() - armedAt).toBeGreaterThan(CONFIRM_GUARD_MS);
    expect(calls).toEqual([]);
    expect(pendingConfirm()?.question).toBe("Stop endpoint fx-endpoint-model (fx-ep-1)?");
    expect(draft()).toBe("okay yes");
    const frame = setup.captureCharFrame().replace(/\s+/g, " ");
    expect(frame).toContain("Typing is not an answer");
    // A y after a pause, typed where the question is, stops it.
    await settle(setup, TYPING_GAP_MS + 150);
    setup.mockInput.pressKey("y");
    await settle(setup, 150);
    expect(calls).toEqual(["endpoint down fx-ep-1"]);
    setup.renderer.destroy();
  });

  it("back in the composer the question lapses and 'yes please' is a draft", async () => {
    const calls: string[] = [];
    const setup = await appWithEndpoint(calls);
    await stopFromPalette(setup);
    // A click in the chat column gives the keys back to the composer.
    setWorkspace("paneFocus", false);
    await settle(setup, 150);
    expect(pendingConfirm()).toBeNull();
    expect(workspace.spaceFeedback).toBe("Endpoint fx-endpoint-model (fx-ep-1) was not stopped.");
    await typeText(setup, "yes please");
    await settle(setup, 150);
    expect(calls).toEqual([]);
    expect(draft()).toBe("yes please");
    setup.renderer.destroy();
  });

  it("a failed stop names a next step that works from there, not a bare 'Press s'", async () => {
    const calls: string[] = [];
    const setup = await appWithEndpoint(calls, false);
    await stopFromPalette(setup);
    setWorkspace("paneConfirm", "guardUntil", 0);
    setup.mockInput.pressKey("y");
    await settle(setup, 150);
    expect(calls).toEqual(["endpoint down fx-ep-1"]);
    const said = workspace.spaceFeedback ?? "";
    expect(said).toContain("To try again, select it under Endpoints in the Infrastructure pane and press s.");
    expect(said).not.toContain("Press s to try again.");
    expect(retryHint("row", "s", "Endpoints")).toBe("Press s to try again.");
    setup.renderer.destroy();
  });
});

describe("the question's owner must hold the keys (unit)", () => {
  it("a key is not an answer when the pane is not focused: it lapses and passes on", async () => {
    const calls: string[] = [];
    recordStops(calls);
    actions.openPane("infrastructure");
    setWorkspace("paneFocus", true);
    armConfirm(stopEndpointConfirm(ENDPOINT));
    expect(pendingConfirm()?.guardUntil).toBe(0);
    setWorkspace("paneFocus", false);
    expect(answerConfirm({ name: "y" })).toBe(false);
    expect(pendingConfirm()).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual([]);
  });

  it("a mouse control on an unfocused pane gives that pane the keys, guarded", () => {
    actions.openPane("sessions");
    expect(workspace.paneFocus).toBe(false);
    askArchiveSession({ id: "fxsess01", name: "fixture session 1" });
    expect(workspace.paneView).toBe("sessions");
    expect(workspace.paneFocus).toBe(true);
    expect(pendingConfirm()?.owner).toBe("pane:sessions");
    expect(pendingConfirm()?.guardUntil).toBeGreaterThan(Date.now());
    // Inside the guard y is swallowed and answers nothing.
    expect(answerConfirm({ name: "y" })).toBe(true);
    expect(pendingConfirm()).not.toBeNull();
  });

  /** Arm from a place without the keys (as the palette does), at time 0. */
  function armMoved(calls: string[]): void {
    resetCardGuardForTests();
    clearConfirm();
    actions.setChatDraft("");
    recordStops(calls);
    setWorkspace("endpoints", [ENDPOINT]);
    actions.openPane("infrastructure");
    setWorkspace("paneFocus", false);
    armConfirm(stopEndpointConfirm(ENDPOINT));
    setWorkspace("paneConfirm", "guardUntil", CONFIRM_GUARD_MS);
  }
  const typeAt = (text: string, start: number, step: number): boolean[] =>
    [...text].map((ch, i) => answerConfirm({ name: ch === " " ? "space" : ch, sequence: ch }, start + i * step));

  it("a burst that began inside the guard carries on past it (clock driven)", async () => {
    const calls: string[] = [];
    armMoved(calls);
    // 125 ms a key from 300 ms: the `y` falls at 1050 ms, after the guard.
    expect(typeAt("okay yes", 300, 125)).toEqual(Array(8).fill(true));
    expect(pendingConfirm()?.hint).toBe(TYPING_HINT);
    expect(draft()).toBe("okay yes");
    // A y after a pause is the answer.
    expect(answerConfirm({ name: "y", sequence: "y" }, 1175 + TYPING_GAP_MS)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual(["endpoint down fx-ep-1"]);
    clearConfirm();
  });

  it("a sentence begun after the guard: its first key answers, the rest is text, no pane verb runs", async () => {
    const calls: string[] = [];
    armMoved(calls);
    // "please stop it": `p` keeps the endpoint; `s` must not ask again.
    expect(typeAt("please stop it", 900, 120)).toEqual(Array(14).fill(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual([]);
    expect(pendingConfirm()).toBeNull();
    expect(draft()).toBe("please stop it");
    expect(workspace.spaceFeedback).toBe(`Endpoint fx-endpoint-model (fx-ep-1) was not stopped. ${TYPED_ON_HINT}`);
    // After a pause the pane has its keys back.
    expect(answerConfirm({ name: "j", sequence: "j" }, 900 + 14 * 120 + TYPING_GAP_MS)).toBe(false);
    clearConfirm();
  });

  it("a question asked in the focused pane is answered at once and takes no text", () => {
    const calls: string[] = [];
    resetCardGuardForTests();
    clearConfirm();
    actions.setChatDraft("");
    recordStops(calls);
    actions.openPane("infrastructure");
    setWorkspace("paneFocus", true);
    armConfirm(stopEndpointConfirm(ENDPOINT));
    expect(answerConfirm({ name: "n", sequence: "n" }, 50)).toBe(true);
    expect(pendingConfirm()).toBeNull();
    // The next pane key, however fast, is the pane's.
    expect(answerConfirm({ name: "j", sequence: "j" }, 100)).toBe(false);
    expect(draft()).toBe("");
  });

  it("an overlay opened above the pane takes the question away", () => {
    actions.openPane("infrastructure");
    setWorkspace("paneFocus", true);
    armConfirm(stopEndpointConfirm(ENDPOINT));
    setWorkspace("listOverlay", "jobgraph");
    expect(answerConfirm({ name: "y" })).toBe(false);
    expect(pendingConfirm()).toBeNull();
    setWorkspace("listOverlay", null);
  });
});

interface Call {
  method: string;
  params: Record<string, unknown>;
}

function workflowBridge(calls: Call[]): void {
  const exec = { execution_id: "exec-0001-abcdef", workflow_name: "relax", status: "running" };
  setCompanionBridgeForTests({
    ensureStarted: async () => {},
    shutdown: async () => {},
    request: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === "workflow.cancel") return { ...exec, status: "cancelled" };
      if (method === "workflow.run") return exec;
      return {};
    },
  } as never);
}

describe("/workflow overlay: c and t ask first (D5)", () => {
  async function overlay(calls: Call[]): Promise<Setup> {
    const setup = await mountApp(140, 40);
    workflowBridge(calls);
    setUmrsWorkflowStore("activeExecutions", {
      "exec-0001-abcdef": { execution_id: "exec-0001-abcdef", workflow_name: "relax", status: "running" },
    } as never);
    setUmrsWorkflowStore("catalog", [{ workflow_name: "relax" } as never]);
    actions.openListOverlay("workflow");
    await settle(setup, 200);
    calls.length = 0;
    return setup;
  }
  const sent = (calls: Call[], method: string) => calls.filter((c) => c.method === method).length;

  it("c on a run asks in the overlay; n keeps it running, only y tries the cancel", async () => {
    const calls: Call[] = [];
    const setup = await overlay(calls);
    setup.mockInput.pressKey("c");
    await settle(setup, 120);
    expect(sent(calls, "workflow.cancel")).toBe(0);
    expect(pendingConfirm()?.question).toBe("Cancel workflow run exec-0001-abcdef (relax)?");
    expect(setup.captureCharFrame().replace(/\s+/g, " ")).toContain("[y] cancel the run · any other key: let it run");
    setup.mockInput.pressKey("n");
    await settle(setup, 120);
    expect(sent(calls, "workflow.cancel")).toBe(0);
    expect(workspace.listOverlay).toBe("workflow");
    setup.mockInput.pressKey("c");
    await settle(setup, 120);
    setup.mockInput.pressKey("y");
    await settle(setup, 200);
    // y ran the cancel. This harness is the offline backend, which refuses
    // workflow commands: the attempt is said as a failure, never as "sent".
    const said = activeTab().chatMessages.map((m) => m.content).join("\n");
    expect(said).toContain("✗ Cancelling workflow run exec-0001-abcdef failed.");
    expect(said).toContain("require a live backend");
    expect(said).not.toContain("was sent");
    setup.renderer.destroy();
  });

  it("t on a workflow asks before it starts a run; a second t does not start it", async () => {
    const calls: Call[] = [];
    const setup = await overlay(calls);
    setup.mockInput.pressArrow("down");
    await settle(setup, 80);
    setup.mockInput.pressKey("t");
    await settle(setup, 120);
    expect(pendingConfirm()?.question).toBe("Start a run of workflow relax?");
    setup.mockInput.pressKey("t");
    await settle(setup, 120);
    expect(sent(calls, "workflow.run")).toBe(0);
    expect(pendingConfirm()).toBeNull();
    setup.renderer.destroy();
  });
});

describe("team overlay: c asks before it cancels the run (D5)", () => {
  it("c shows the question in the overlay; only y sends the cancel", async () => {
    const calls: Call[] = [];
    const setup = await mountApp(140, 40);
    setCompanionBridgeForTests({
      ensureStarted: async () => {},
      shutdown: async () => {},
      request: async (method: string, params: Record<string, unknown> = {}) => {
        calls.push({ method, params });
        return {};
      },
    } as never);
    setTeamsState("status", "team-42", { session_id: "team-42", name: "review-crew", status: "running", agents: {} } as never);
    actions.setTeamDetailId("team-42");
    await settle(setup, 200);
    const cancels = () => calls.filter((c) => /cancel/.test(c.method)).length;
    setup.mockInput.pressKey("c");
    await settle(setup, 120);
    expect(cancels()).toBe(0);
    expect(pendingConfirm()?.question).toBe("Cancel team run team-42 (review-crew)?");
    expect(setup.captureCharFrame().replace(/\s+/g, " ")).toContain("Cancel team run team-42 (review-crew)?");
    setup.mockInput.pressKey("x");
    await settle(setup, 120);
    expect(cancels()).toBe(0);
    expect(workspace.teamDetailId).toBe("team-42");
    setup.mockInput.pressKey("c");
    await settle(setup, 120);
    setup.mockInput.pressKey("y");
    await settle(setup, 200);
    expect(cancels()).toBe(1);
    setup.renderer.destroy();
  });
});

describe("a confirmed Work verb that could not be sent says so (D6)", () => {
  it("y on a refused request ends in a failure sentence, not in 'was sent'", async () => {
    const { workConfirm, workflowRunAsk } = await import("../src/lib/work-confirm");
    actions.openPane("work");
    setWorkspace("paneFocus", true);
    let busy = false;
    const refuse = async () => {
      throw new Error("bridge is not running");
    };
    armConfirm(workConfirm(workflowRunAsk("relax"), refuse, (on) => (busy = on)));
    expect(answerConfirm({ name: "y" })).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(workspace.spaceFeedback).toBe(
      "✗ Starting a run of workflow relax failed: the R4 backend stopped. Start the console again. (bridge is not running)",
    );
    expect(busy).toBe(false);
  });
});
