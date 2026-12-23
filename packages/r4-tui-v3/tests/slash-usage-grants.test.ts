/**
 * /usage and /grants render the field names returned by the server.
 * The bridge is mocked so these rows exercise the real slash dispatch path.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { setCompanionBridgeForTests } from "../src/bridge/jsonl-client";
import { dispatchSlashCommand } from "../src/commands/slash";
import { setDemoMode } from "../src/lib/console-mode";
import { resetWorkspace, workspace } from "../src/stores";

const originalBackend = process.env.R4_TUI_BACKEND;
const replies = new Map<string, unknown>();
const calls: Array<{ method: string; params: Record<string, unknown> }> = [];

function noticeText(): string {
  return workspace.chatMessages.map((message) => message.content).join("\n");
}

beforeEach(() => {
  process.env.R4_TUI_BACKEND = "live";
  setDemoMode(false);
  resetWorkspace();
  replies.clear();
  calls.length = 0;
  setCompanionBridgeForTests({
    request: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      if (!replies.has(method)) throw new Error(`Unexpected RPC: ${method}`);
      return replies.get(method);
    },
  } as never);
});

afterEach(() => {
  setCompanionBridgeForTests(null);
  resetWorkspace();
});

afterAll(() => {
  if (originalBackend === undefined) delete process.env.R4_TUI_BACKEND;
  else process.env.R4_TUI_BACKEND = originalBackend;
});

describe("/usage and /grants server row fields", () => {
  it("/usage renders the aggregated prompt, completion and total token counts", async () => {
    replies.set("usage.me", {
      user_id: "alice",
      group_by: "model",
      rows: [{
        model: "server-model",
        total_prompt_tokens: 120,
        total_completion_tokens: 30,
        total_tokens: 150,
      }],
    });

    expect(await dispatchSlashCommand("/usage")).toEqual({ kind: "handled" });
    expect(calls).toEqual([{ method: "usage.me", params: {} }]);
    expect(noticeText()).toContain("server-model · p=120 · c=30 · Σ=150");
  });

  it("/grants renders created_by as the grantor", async () => {
    replies.set("grants.mine", {
      grants: [{
        grant_id: "grant-1",
        asset_kind: "model",
        asset_id: "server-model",
        version_pin: "v1",
        created_by: "grantor",
      }],
      count: 1,
    });

    expect(await dispatchSlashCommand("/grants")).toEqual({ kind: "handled" });
    expect(calls).toEqual([{ method: "grants.mine", params: {} }]);
    expect(noticeText()).toContain("model:server-model · grantor · pin=v1");
  });
});
