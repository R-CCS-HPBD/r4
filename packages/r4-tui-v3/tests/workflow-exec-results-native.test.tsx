/** Execution-overlay results open the existing management card directly. */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { actions, resetWorkspace, workspace } from "../src/stores";
import { ListOverlay } from "../src/components/list-overlay";
import { setUmrsWorkflowStore } from "../src/stores/umrs-workflow";
import { setCompanionBridgeForTests } from "../src/bridge/jsonl-client";
import { setDemoMode } from "../src/lib/console-mode";
import type { RpcMethod, RpcResult } from "../src/bridge/rpc";

const EXEC_ID = "exec-native-card-123456";
const savedBackendEnv = process.env["R4_TUI_BACKEND"];

type FakeReplies = { [M in RpcMethod]?: RpcResult<M> | Error | Record<string, unknown> };

function fakeBridge(replies: FakeReplies) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  return {
    calls,
    ensureStarted: async () => {},
    request: async (method: RpcMethod, params: Record<string, unknown>) => {
      calls.push({ method, params });
      const reply = replies[method];
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
}

async function pressResults(reply: FakeReplies["workflow.results"]) {
  const bridge = fakeBridge({ "workflow.results": reply });
  setCompanionBridgeForTests(bridge as never);
  setUmrsWorkflowStore("activeExecutions", EXEC_ID, {
    execution_id: EXEC_ID,
    workflow_name: "native-pipeline",
    status: "completed",
    progress: 1,
  });
  const setup = await testRender(() => <ListOverlay />, { width: 120, height: 40 });
  try {
    actions.openListOverlay("workflow");
    await setup.renderOnce();
    setup.mockInput.pressKey("r" as never);
    await setup.renderOnce();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await setup.renderOnce();
  } finally {
    setup.renderer.destroy();
  }
  return bridge;
}

function expectOneResultsFetch(bridge: ReturnType<typeof fakeBridge>) {
  expect(bridge.calls).toEqual([
    { method: "workflow.results", params: { execution_id: EXEC_ID, native: true } },
  ]);
}

describe("workflow execution overlay results", () => {
  beforeEach(() => {
    resetWorkspace();
    setUmrsWorkflowStore("activeExecutions", {});
    setDemoMode(false);
    process.env["R4_TUI_BACKEND"] = "http";
  });

  afterEach(() => {
    setCompanionBridgeForTests(null);
    resetWorkspace();
    setUmrsWorkflowStore("activeExecutions", {});
  });

  afterAll(() => {
    if (savedBackendEnv === undefined) delete process.env["R4_TUI_BACKEND"];
    else process.env["R4_TUI_BACKEND"] = savedBackendEnv;
  });

  it("opens the exact native result payload as a wf-results card", async () => {
    const payload = {
      execution_id: EXEC_ID,
      workflow_name: "native-pipeline",
      status: "completed",
      ok: true,
      steps: { publish: { status: "completed", outputs: ["report"] } },
      artifacts: [{ name: "report", uri: "artifact://report" }],
      result_manifest: {
        schema_version: 1,
        execution_id: EXEC_ID,
        outputs: [{ bucket: "results", key: "native/report.txt", size_bytes: 42 }],
        verification: { status: "verified", checked: true },
      },
    };

    const bridge = await pressResults(payload);

    expectOneResultsFetch(bridge);
    const cards = workspace.chatMessages.filter((message) => message.mgmtCard);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.mgmtCard).toEqual({
      v: 1,
      type: "wf-results",
      payload,
    });
    expect(workspace.chatMessages.some((message) => message.content.includes("results ready"))).toBe(false);
  });

  it("keeps an unsuccessful result as an honest notice without a success card", async () => {
    const bridge = await pressResults({
      execution_id: EXEC_ID,
      ok: false,
      error: "publish step failed",
    });

    expectOneResultsFetch(bridge);
    expect(workspace.chatMessages.filter((message) => message.mgmtCard?.type === "wf-results")).toHaveLength(0);
    expect(workspace.chatMessages.at(-1)?.content).toContain("publish step failed");
  });

  it("keeps a results request error as a notice without a success card", async () => {
    const bridge = await pressResults(new Error("manifest unavailable"));

    expectOneResultsFetch(bridge);
    expect(workspace.chatMessages.filter((message) => message.mgmtCard?.type === "wf-results")).toHaveLength(0);
    expect(workspace.chatMessages.at(-1)?.content).toContain("workflow action failed: manifest unavailable");
  });
});
