/** Native workflow result manifests stay separate from live execution status. */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { actions, resetWorkspace, workspace } from "../src/stores";
import { ListOverlay, workflowResultsNotice } from "../src/components/list-overlay";
import {
  setUmrsWorkflowStore,
  umrsWorkflowActions,
  umrsWorkflowStore,
} from "../src/stores/umrs-workflow";
import { setCompanionBridgeForTests } from "../src/bridge/jsonl-client";
import { setDemoMode } from "../src/lib/console-mode";
import type { RpcMethod, RpcResult } from "../src/bridge/rpc";

const EXEC_ID = "exec-native-123456";
const savedBackendEnv = process.env["R4_TUI_BACKEND"];

type FakeReplies = { [M in RpcMethod]?: RpcResult<M> | Error | Record<string, unknown> };

function fakeBridge(replies: FakeReplies) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  return {
    calls,
    ensureStarted: async () => {},
    request: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      const reply = replies[method as RpcMethod];
      if (reply instanceof Error) throw reply;
      if (reply === undefined) throw new Error(`unexpected ${method}`);
      return reply;
    },
  };
}

const previousExecution = {
  execution_id: EXEC_ID,
  workflow_name: "example-pipeline",
  status: "running",
  progress: 0.5,
  results: { steps: { ingest: { status: "running" } } },
  _scopeProjectId: "project-a",
};

const manifest = {
  execution_id: EXEC_ID,
  outputs: [
    {
      bucket: "project-output",
      key: "runs/native/result.csv",
      checksum: { algorithm: "sha256", value: "abc123" },
      verification_state: "verified",
    },
    { bucket: "project-output", key: "runs/native/summary.json" },
  ],
  checksums: { "runs/native/summary.json": "sha256:def456" },
  verification: { status: "verified", checked: true },
};

beforeEach(() => {
  setDemoMode(false);
  process.env["R4_TUI_BACKEND"] = "live";
  resetWorkspace();
  setUmrsWorkflowStore("activeExecutions", {});
  setUmrsWorkflowStore("catalog", []);
  setUmrsWorkflowStore("lastError", null);
});

afterEach(() => {
  setCompanionBridgeForTests(null);
});

afterAll(() => {
  if (savedBackendEnv === undefined) delete process.env["R4_TUI_BACKEND"];
  else process.env["R4_TUI_BACKEND"] = savedBackendEnv;
});

describe("native workflow results", () => {
  it("requests the native manifest without replacing tracked execution status", async () => {
    const bridge = fakeBridge({ "workflow.results": manifest });
    setCompanionBridgeForTests(bridge as never);
    setUmrsWorkflowStore("activeExecutions", EXEC_ID, previousExecution);

    const result = await umrsWorkflowActions.fetchResults(EXEC_ID);

    expect(result).toEqual(manifest);
    expect(bridge.calls).toEqual([
      { method: "workflow.results", params: { execution_id: EXEC_ID, native: true } },
    ]);
    expect(umrsWorkflowStore.activeExecutions[EXEC_ID]).toEqual(previousExecution);
  });

  it("summarizes output identity, checksums, and verification honestly", () => {
    const notice = workflowResultsNotice(manifest);
    expect(notice).toContain("2 outputs");
    expect(notice).toContain("verification verified");
    expect(notice).toContain("project-output/runs/native/result.csv");
    expect(notice).toContain("sha256:abc123");
    expect(notice).toContain("project-output/runs/native/summary.json");
    expect(notice).toContain("sha256:def456");

    const unverified = workflowResultsNotice({
      execution_id: EXEC_ID,
      outputs: [{ bucket: "project-output", key: "runs/native/unknown.csv" }],
    });
    expect(unverified).toContain("1 output");
    expect(unverified).toContain("verification not reported");
    expect(unverified).not.toContain("verification verified");
  });

  it("the work-pane [r] action opens the native manifest card", async () => {
    const bridge = fakeBridge({ "workflow.results": manifest });
    setCompanionBridgeForTests(bridge as never);
    setUmrsWorkflowStore("activeExecutions", EXEC_ID, previousExecution);
    const setup = await testRender(() => ListOverlay(), { width: 120, height: 40 });
    try {
      actions.openListOverlay("workflow");
      await setup.renderOnce();
      setup.mockInput.pressKey("r" as never);
      await setup.renderOnce();
      await new Promise((resolve) => setTimeout(resolve, 50));
      await setup.renderOnce();

      expect(bridge.calls).toEqual([
        { method: "workflow.results", params: { execution_id: EXEC_ID, native: true } },
      ]);
      expect(workspace.chatMessages.at(-1)?.mgmtCard).toEqual({
        v: 1,
        type: "wf-results",
        payload: manifest,
      });
      expect(umrsWorkflowStore.activeExecutions[EXEC_ID]).toEqual(previousExecution);
    } finally {
      setup.renderer.destroy();
    }
  });
});
