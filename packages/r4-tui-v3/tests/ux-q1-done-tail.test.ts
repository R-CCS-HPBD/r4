/**
 * UX-Q1 (ui-overhaul-plan-2026-11-24 §7, wave 1a): the completion tail says
 * "done" once. The tail builder passed "done (…)" to an action that already
 * prefixed "✓ done — ", so every tool turn ended with "✓ done — done (…)".
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { actions, resetWorkspace, workspace } from "../src/stores";
import { setDemoMode } from "../src/lib/console-mode";
import { agentActions } from "../src/stores/agent-runtime";
import { stopBackendPoller } from "../src/hooks/useBackend";
import { stopKnowledgePoller } from "../src/hooks/useKnowledge";
import type { ActivityLine } from "../src/lib/tool-activity";

const TOOL: ActivityLine = { status: "ok", text: "✓ file_write", name: "file_write" };

function doneCount(text: string): number {
  return text.match(/\bdone\b/g)?.length ?? 0;
}

beforeEach(() => {
  stopBackendPoller();
  stopKnowledgePoller();
  setDemoMode(false);
  agentActions.resetAgentRuntime();
  resetWorkspace();
  actions.closeAllOverlays();
});

describe("completion tail", () => {
  it("the tail action writes one 'done'", () => {
    actions.sendTurnComplete("t-1", "2 actions · 1.5s");
    const tail = workspace.chatMessages.find((m) => m.noticeKey === "turn-done:t-1");
    expect(tail?.content).toBe("✓ done (2 actions · 1.5s)");
  });

  it("a real tool turn ends with one 'done'", async () => {
    const steps: Array<() => void | Record<string, unknown>> = [
      () => ({ model: "m" }),
      () => actions.setTurnToolActivity([TOOL]),
      () => ({ delta: "Wrote a.py." }),
      () => ({ done: true }),
    ];
    actions.setChatBackend({
      async chat() {
        return "unused";
      },
      async *chatStream() {
        for (const step of steps) {
          const chunk = step();
          if (chunk) yield chunk;
        }
      },
    });
    actions.sendChatMessage("write a.py");
    await new Promise((resolve) => setTimeout(resolve, 200));

    const tails = workspace.chatMessages.filter((m) => (m.noticeKey ?? "").startsWith("turn-done:"));
    expect(tails).toHaveLength(1);
    expect(tails[0]!.content).toContain("1 action");
    expect(doneCount(tails[0]!.content)).toBe(1);
  });
});
