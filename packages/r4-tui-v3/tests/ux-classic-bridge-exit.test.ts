/**
 * UX review 2026-12-30, tui-classic-rubric-17 (decisions D3, D4): losing
 * and restoring the backend process is said in words, with what was lost.
 *
 * On the base the only change after the bridge was killed was a "!" after
 * the tab title; the next message was answered by a new process that knew
 * nothing of the conversation, no row said so, and the "!" stayed.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { handleInitState, resetCompanionRuntimeBridgeForTests } from "../src/bridge/companion-runtime-bridge";
import { BRIDGE_STOPPED_TEXT, bridgeRestartText, resetBridgeExits } from "../src/lib/bridge-exit";
import { setDemoMode } from "../src/lib/console-mode";
import { stopBackendPoller } from "../src/hooks/useBackend";
import { stopKnowledgePoller } from "../src/hooks/useKnowledge";
import { actions, resetWorkspace, workspace } from "../src/stores";
import { agentActions } from "../src/stores/agent-runtime";
import { routeTabEvent, withEventTarget } from "../src/tabs/registry";

beforeEach(() => {
  stopBackendPoller();
  stopKnowledgePoller();
  setDemoMode(false);
  agentActions.resetAgentRuntime();
  resetCompanionRuntimeBridgeForTests();
  resetBridgeExits();
  resetWorkspace();
  actions.closeAllOverlays();
});

const tab = () => workspace.chatTabs.find((t) => t.id === workspace.activeChatTabId)!;
const rows = () => workspace.chatMessages.map((m) => m.content);
const initState = (sessionId: string) => handleInitState({ session: { id: sessionId } });

function killBridge(): void {
  routeTabEvent(workspace.activeChatTabId, "exit", new Error("bridge exited: Killed"));
}

describe("the backend process stops", () => {
  it("a row says so, with the next step; the tab is flagged", () => {
    initState("s-1");
    killBridge();
    expect(rows()).toContain(BRIDGE_STOPPED_TEXT);
    expect(BRIDGE_STOPPED_TEXT).toContain("your next message starts it again");
    expect(BRIDGE_STOPPED_TEXT).toContain("/logs");
    expect(tab().needsAttention).toBe(true);
  });
});

describe("the backend process starts again", () => {
  it("with a new session: a row says the earlier messages are unknown to it; the '!' goes", () => {
    initState("s-1");
    killBridge();
    initState("s-2");
    const lost = bridgeRestartText("s-1", "s-2");
    expect(rows()).toContain(lost);
    expect(lost).toContain("does not know the earlier messages");
    expect(lost).toContain("/sessions");
    expect(tab().needsAttention).toBe(false);
  });

  it("into the same session: the conversation continues", () => {
    initState("s-1");
    killBridge();
    initState("s-1");
    expect(rows()).toContain("R4 backend restarted. This conversation continues.");
    expect(tab().needsAttention).toBe(false);
  });

  it("a background tab that restarts into its own session is compared with its own id", () => {
    const first = workspace.activeChatTabId;
    initState("s-A");
    const second = actions.tabCreate()!;
    initState("s-B");
    actions.tabActivate(first);
    routeTabEvent(second, "exit", new Error("bridge exited: Killed"));
    withEventTarget(second, () => initState("s-B"));
    actions.tabActivate(second);
    expect(rows()).toContain("R4 backend restarted. This conversation continues.");
    expect(rows().some((row) => row.includes("new session"))).toBe(false);
  });

  it("a first start, or a start without a stop before it, adds no restart row", () => {
    initState("s-1");
    initState("s-1");
    expect(rows().some((row) => row.includes("restarted"))).toBe(false);
  });
});

describe("a message that got no answer returns to the composer (D3)", () => {
  async function send(text: string, draft = ""): Promise<void> {
    actions.setChatBackend({
      async chat() {
        return "unused";
      },
      async *chatStream() {
        yield { delta: "[Chat unavailable] The Research Companion bridge exited during this turn.", model: "offline", fallback: true };
        yield { done: true };
      },
    });
    if (draft) actions.setChatDraft(draft);
    actions.sendChatMessage(text);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  it("empty composer: the text is back and a row says so", async () => {
    await send("compare the two runs");
    expect(workspace.pendingChatDraft).toBe("compare the two runs");
    expect(rows().at(-1)).toContain("back in the composer");
  });

  it("a draft typed meanwhile is never overwritten", async () => {
    await send("compare the two runs", "something new");
    expect(workspace.pendingChatDraft).not.toBe("compare the two runs");
  });
});
