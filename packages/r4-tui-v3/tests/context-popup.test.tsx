/** /context: a live, graphical read-only snapshot, available during a turn. */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { ContextPopupOverlay } from "../src/components/context-popup-overlay";
import { registerCompanionBridgeProvider, setCompanionBridgeForTests } from "../src/bridge/jsonl-client";
import { dispatchSlashCommand } from "../src/commands/slash";
import {
  closeContextPopup,
  contextGauge,
  contextPartBar,
  contextPopupOpen,
  openContextPopup,
  requestParts,
} from "../src/lib/context-popup";
import { setDemoMode } from "../src/lib/console-mode";
import { chatInputFocused } from "../src/lib/chat-input-focus";
import { terminalKeysBlocked } from "../src/terminal/interceptor";
import { STORE_LAYERS } from "../src/keymap/store-claims";
import { resetWorkspace, setWorkspace, workspace } from "../src/stores";
import { stopBackendPoller } from "../src/hooks/useBackend";
import { stopKnowledgePoller } from "../src/hooks/useKnowledge";
import type { ContextStatus } from "../src/bridge/rpc-types.gen";

const CONTEXT: ContextStatus = {
  window: 10_000,
  window_basis: "endpoint",
  budget: 8_000,
  compaction_threshold: 0.8,
  current: { used_tokens: 5_000, limit_tokens: 8_000 },
  last_request: {
    system_tokens: 400,
    instruction_tokens: 600,
    instruction_files: [],
    instruction_cap_chars: 8_000,
    skill_body_tokens: 100,
    history_tokens: 2_000,
    history_kept: 6,
    history_total: 8,
    tool_schemas: 12,
    tool_callable: 10,
    tool_tokens: 500,
    turn_context_tokens: 200,
    retrieval_tokens: 100,
    message_tokens: 200,
    window: 10_000,
    window_basis: "endpoint",
    budget: 8_000,
    reserve_tokens: 2_000,
    total_tokens: 4_000,
  },
  turns: 3,
  messages: 9,
  prompt_tokens: 12_000,
  completion_tokens: 3_000,
  total_tokens: 15_000,
};

function fakeBridge(request: (method: string) => Promise<unknown>): void {
  const bridge = { request } as never;
  setCompanionBridgeForTests(bridge);
  registerCompanionBridgeProvider(() => bridge);
}

let savedBackendEnv: string | undefined;

beforeEach(() => {
  savedBackendEnv = process.env.R4_TUI_BACKEND;
  delete process.env.R4_TUI_BACKEND;
  stopBackendPoller();
  stopKnowledgePoller();
  setDemoMode(false);
  resetWorkspace();
});

afterEach(() => {
  if (savedBackendEnv !== undefined) process.env.R4_TUI_BACKEND = savedBackendEnv;
  savedBackendEnv = undefined;
  closeContextPopup();
  registerCompanionBridgeProvider(null);
  setCompanionBridgeForTests(null);
  resetWorkspace();
});

describe("context usage graphics", () => {
  it("shares the latest measured usage and effective limit with the ctx chip", () => {
    expect(contextGauge(CONTEXT, 20)).toEqual({
      bar: "█████████████░░░░░░░",
      percent: 62.5,
      used: 5_000,
      limit: 8_000,
    });
    expect(contextGauge({ ...CONTEXT, current: null, last_request: null }, 20)).toBeNull();
    expect(contextGauge({ ...CONTEXT, current: null }, 20)?.used).toBe(4_000);
    expect(contextPartBar(2_000, 4_000, 10)).toBe("█████░░░░░");
    expect(requestParts(CONTEXT.last_request!).map((part) => part.label)).toEqual([
      "system prompt",
      "instructions",
      "history",
      "tool schemas",
      "turn context",
      "retrieval",
      "your message",
    ]);
  });

  it("keeps short-terminal rows readable and reaches the totals by scrolling", async () => {
    setWorkspace("contextPopup", {
      ownerTabId: workspace.activeChatTabId,
      loading: false,
      error: "",
      data: CONTEXT,
    });
    const setup = await testRender(() => <ContextPopupOverlay />, { width: 100, height: 24 });
    await setup.renderOnce();
    const first = setup.captureCharFrame();
    expect(first).toContain("R4 request budget: 8,000 tokens");
    expect(first).not.toContain("R40requestnbudget");
    setup.mockInput.pressKey("END");
    await setup.renderOnce();
    const last = setup.captureCharFrame();
    expect(last).toContain("15,000");
    expect(last).toContain("Esc/q close");
    setup.renderer.destroy();
  });

  it("keeps exact counts and the close hint readable on a 20-column short terminal", async () => {
    setWorkspace("contextPopup", {
      ownerTabId: workspace.activeChatTabId,
      loading: false,
      error: "",
      data: CONTEXT,
    });
    const setup = await testRender(() => <ContextPopupOverlay />, { width: 20, height: 24 });
    await setup.renderOnce();
    setup.mockInput.pressKey("END");
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("15,000");
    expect(frame).toContain("Esc/q");
    setup.renderer.destroy();
  });

  it("distinguishes an unknown window from a missing request", async () => {
    setWorkspace("contextPopup", {
      ownerTabId: workspace.activeChatTabId,
      loading: false,
      error: "",
      data: {
        ...CONTEXT,
        window: null,
        current: null,
        last_request: { ...CONTEXT.last_request!, window: null },
      },
    });
    const setup = await testRender(() => <ContextPopupOverlay />, { width: 100, height: 40 });
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Window unknown");
    expect(frame).not.toContain("No model request yet");
    setup.renderer.destroy();
  });

  it("renders the gauge, composition and session totals in the popup", async () => {
    setWorkspace("contextPopup", {
      ownerTabId: workspace.activeChatTabId,
      loading: false,
      error: "",
      data: CONTEXT,
    });
    const setup = await testRender(() => <ContextPopupOverlay />, { width: 100, height: 40 });
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Context window");
    expect(frame).toContain("62.5%");
    expect(frame).toContain("5,000 / 8,000");
    expect(frame).toContain("history");
    expect(frame).toContain("Session totals");
    expect(frame).toContain("15,000");
    expect(frame).toContain("r refresh");
    setup.renderer.destroy();
  });
});

describe("/context while a turn is running", () => {
  it("uses the read-only RPC and never dispatches a slash turn", async () => {
    const methods: string[] = [];
    fakeBridge((method: string) => {
      methods.push(method);
      return Promise.resolve({ context: CONTEXT });
    });
    setWorkspace("chatStreaming", true);
    const pending = dispatchSlashCommand("/context");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(contextPopupOpen()).toBe(true);
    expect(workspace.chatStreaming).toBe(true);
    expect(await pending).toEqual({ kind: "handled" });
    expect(methods).toEqual(["get_context"]);
    expect(workspace.contextPopup?.data).toEqual(CONTEXT);
    expect(workspace.chatStreaming).toBe(true);
  });

  it("shows an honest fetch error instead of an empty gauge", async () => {
    fakeBridge(() => Promise.reject(new Error("bridge busy")));
    await openContextPopup();
    expect(workspace.contextPopup?.data).toBeNull();
    expect(workspace.contextPopup?.error).toContain("bridge busy");
    expect(workspace.contextPopup?.loading).toBe(false);
  });

  it("ignores a response that arrives after the popup closes", async () => {
    let release: (value: unknown) => void = () => {};
    fakeBridge(() => new Promise((resolve) => (release = resolve)));
    const pending = openContextPopup();
    closeContextPopup();
    release({ context: CONTEXT });
    await pending;
    expect(workspace.contextPopup).toBeNull();
  });

  it("keeps a hidden owner's response for when its tab becomes visible again", async () => {
    let release: (value: unknown) => void = () => {};
    fakeBridge(() => new Promise((resolve) => (release = resolve)));
    const ownerTabId = workspace.activeChatTabId;
    const pending = openContextPopup();
    setWorkspace("activeChatTabId", "another-tab");
    release({ context: CONTEXT });
    await pending;
    setWorkspace("activeChatTabId", ownerTabId);
    expect(workspace.contextPopup?.data).toEqual(CONTEXT);
    expect(workspace.contextPopup?.loading).toBe(false);
  });

  it("owns the keyboard without cancelling the turn, and Esc closes only the popup", () => {
    setWorkspace("chatStreaming", true);
    setWorkspace("contextPopup", {
      ownerTabId: workspace.activeChatTabId,
      loading: false,
      error: "",
      data: CONTEXT,
    });
    expect(contextPopupOpen()).toBe(true);
    expect(chatInputFocused()).toBe(false);
    expect(terminalKeysBlocked()).toBe(true);
    const layer = STORE_LAYERS.find((candidate) => candidate.owner === "context-popup")!;
    expect(layer.onEscape?.()).toBe(true);
    expect(workspace.contextPopup).toBeNull();
    expect(workspace.chatStreaming).toBe(true);
  });
});
