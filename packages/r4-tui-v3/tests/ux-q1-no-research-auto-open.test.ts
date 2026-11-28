/**
 * UX-Q1 (ui-overhaul-plan-2026-11-24 §2.6 "Nothing auto-opens", §7 wave 1a):
 * tracking a running execution never opens the Research pane. It used to
 * open that pane once per execution id whenever no pane was open, which
 * moved the layout under the user without a key press.
 */
import { afterAll, beforeEach, expect, it } from "bun:test";
import { actions, workspace } from "../src/stores";
import {
  _clearExecutionPollsForTests,
  setUmrsWorkflowStore,
  umrsWorkflowActions,
  umrsWorkflowStore,
} from "../src/stores/umrs-workflow";
import { setCompanionBridgeForTests } from "../src/bridge/jsonl-client";
import type { CompanionBridgeClient } from "../src/bridge/jsonl-client";
import { setDemoMode } from "../src/lib/console-mode";

const savedBackendEnv = process.env["R4_TUI_BACKEND"];
afterAll(() => {
  if (savedBackendEnv === undefined) delete process.env["R4_TUI_BACKEND"];
  else process.env["R4_TUI_BACKEND"] = savedBackendEnv;
  setCompanionBridgeForTests(null);
  _clearExecutionPollsForTests();
});

let status = "running";
let serial = 0;
const execId = () => `exec-uxq1-${serial}`;
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

const bridge = {
  ensureStarted: async () => undefined,
  request: async (method: string) =>
    method === "workflow.detail"
      ? { execution: { execution_id: execId(), workflow_name: "wf", status, steps: [{ name: "prep", status }] } }
      : {},
} as unknown as CompanionBridgeClient;

beforeEach(() => {
  delete process.env["R4_TUI_BACKEND"];
  setDemoMode(false);
  actions.resetWorkspace();
  actions.closeAllOverlays();
  _clearExecutionPollsForTests();
  setUmrsWorkflowStore({ catalog: [], activeExecutions: {}, lastError: null, loading: false });
  setCompanionBridgeForTests(bridge);
  serial += 1; // a fresh id per test: the old one-shot registry was per id
});

for (const live of ["running", "submitted"]) {
  it(`a ${live} execution leaves the pane closed`, async () => {
    status = live;
    expect(workspace.paneView).toBeNull();
    await umrsWorkflowActions.refreshStatus(execId());
    await settle();
    expect(umrsWorkflowStore.activeExecutions[execId()]!.status).toBe(live);
    expect(workspace.paneView).toBeNull();
  });
}

it("the user's own open still works while an execution runs", async () => {
  status = "running";
  await umrsWorkflowActions.refreshStatus(execId());
  await settle();
  actions.openPane("research");
  expect(workspace.paneView).toBe("research");
});
