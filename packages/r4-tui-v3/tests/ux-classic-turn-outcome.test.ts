/**
 * UX review 2026-12-30, tui-classic-rubric-16 (decisions D4, D6): a failed
 * turn is marked failed.
 *
 * On the base a turn that ended in "[Chat unavailable] Rate limit exceeded:
 * 429 …" was followed by a green "✓ done (1 action)", its header said "chat
 * down", the advice was the server's "check /quota first (owner-scoped
 * gauge), or switch models", and the status bar kept "● companion: last:
 * file_read" for good.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import {
  handleTurnFailed,
  onBridgeEvent,
  resetCompanionRuntimeBridgeForTests,
} from "../src/bridge/companion-runtime-bridge";
import { setDemoMode } from "../src/lib/console-mode";
import type { ActivityLine } from "../src/lib/tool-activity";
import { RATE_LIMIT_NEXT_STEP, failureLabel, nextStepLine, turnFailed, turnTailText } from "../src/lib/turn-outcome";
import { stopBackendPoller } from "../src/hooks/useBackend";
import { stopKnowledgePoller } from "../src/hooks/useKnowledge";
import { actions, resetWorkspace, workspace } from "../src/stores";
import { agentActions, agentRuntime } from "../src/stores/agent-runtime";

const RATE_LIMITED =
  "[Chat unavailable] Rate limit exceeded: 429 Too Many Requests (requests per minute)\n→ " + RATE_LIMIT_NEXT_STEP;
const TOOL: ActivityLine = { status: "ok", text: "✓ file_read", name: "file_read" };

beforeEach(() => {
  stopBackendPoller();
  stopKnowledgePoller();
  setDemoMode(false);
  agentActions.resetAgentRuntime();
  resetCompanionRuntimeBridgeForTests();
  resetWorkspace();
  actions.closeAllOverlays();
});

/** A turn that ran one tool, streamed `partial`, then ended in `reply`. */
async function runTurn(reply: string, partial = "Looking at the picks first."): Promise<void> {
  actions.setChatBackend({
    async chat() {
      return "unused";
    },
    async *chatStream() {
      yield { model: "m" };
      if (partial) yield { delta: partial };
      actions.setTurnToolActivity([TOOL]);
      if (partial) yield { roundBreak: true };
      yield reply.startsWith("[Chat unavailable]") ? { delta: reply, model: "offline", fallback: true } : { delta: reply };
      yield { done: true };
    },
  });
  actions.sendChatMessage("read the picks");
  await new Promise((resolve) => setTimeout(resolve, 200));
}

const tail = () => workspace.chatMessages.find((m) => (m.noticeKey ?? "").startsWith("turn-done:"))?.content ?? "";

describe("the words of a failed turn", () => {
  it("the header says what failed, with a mark that is not colour", () => {
    expect(failureLabel(RATE_LIMITED)).toBe("✗ rate limited");
    expect(failureLabel("[Chat unavailable] LLM/gateway network failed (handshake)")).toBe("✗ gateway down");
    expect(failureLabel("[Chat unavailable] The Research Companion bridge exited during this turn")).toBe("✗ backend stopped");
    expect(failureLabel("[Chat unavailable] LLM provider returned a server error (API error: 502)")).toBe("✗ model error");
    expect(failureLabel("[Chat unavailable] Research Companion bridge failed")).toBe("✗ failed");
  });

  it("an error that only mentions the word quota is not a rate limit", () => {
    const other = "[Chat unavailable] context length exceeded: reduce your request quota of tokens";
    expect(failureLabel(other)).toBe("✗ failed");
    expect(failureLabel("[Chat unavailable] Too Many Requests")).toBe("✗ rate limited");
    expect(failureLabel("[Chat unavailable] Daily token limit reached (1,000 tokens/day for user a)")).toBe("✗ limit reached");
  });

  it("the tail: done or turn failed", () => {
    expect(turnTailText(false, "2 actions · 1.5s")).toBe("✓ done (2 actions · 1.5s)");
    expect(turnTailText(true, "1 action")).toBe("✗ turn failed (1 action)");
    expect(turnFailed(RATE_LIMITED)).toBe(true);
    expect(turnFailed("All good. [Chat unavailable] is a phrase")).toBe(false);
  });

  it("a rate limit gets the console's own next step, other errors the server's", () => {
    const server = "Rate limited — check /quota first (owner-scoped gauge), or switch models.";
    for (const type of ["RateLimitError", "QuotaRefusedError"]) {
      const line = nextStepLine(type, server);
      expect(line).toContain("/quota");
      expect(line).toContain("/models");
      expect(line).not.toContain("owner-scoped");
    }
    expect(nextStepLine("APIError", "Sign in again with /login.")).toBe("Sign in again with /login.");
    expect(nextStepLine(undefined, "")).toBe("");
  });
});

describe("a failed turn in the transcript", () => {
  it("ends in '✗ turn failed', never '✓ done'", async () => {
    await runTurn(RATE_LIMITED);
    expect(tail()).toBe("✗ turn failed (1 action)");
    expect(workspace.chatMessages.some((m) => m.content.includes("✓ done"))).toBe(false);
    // Work was done before the failure: the text is not put back.
    expect(workspace.pendingChatDraft).not.toBe("read the picks");
  });

  it("a turn that worked still ends in '✓ done'", async () => {
    await runTurn("Read them.");
    expect(tail()).toBe("✓ done (1 action)");
  });
});

describe("the status bar's agent line after a failed turn", () => {
  const live = () => agentRuntime.agents.filter((a) => ["running", "planning", "waiting"].includes(a.state));

  it("the companion row is closed as failed (it stayed 'waiting · last: <tool>')", () => {
    onBridgeEvent({ type: "tool_call", data: { name: "file_read", arguments: {}, tool_call_id: "tc-1" } });
    onBridgeEvent({ type: "tool_result", data: { name: "file_read", result: "ok", tool_call_id: "tc-1" } });
    expect(live().map((a) => a.currentTask)).toEqual(["last: file_read"]);
    handleTurnFailed();
    expect(live()).toEqual([]);
    expect(agentRuntime.agents.map((a) => [a.state, a.currentTask])).toEqual([["failed", "turn failed"]]);
  });
});
