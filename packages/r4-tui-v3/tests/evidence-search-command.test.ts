/** /evidence search/get wire and rendering pins (D-45). */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { resetWorkspace, workspace } from "../src/stores";

const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
let reply: unknown = {};
let failure: Error | null = null;

mock.module("../src/lib/console-mode", () => ({
  isOfflineBackend: () => false,
}));
mock.module("../src/bridge", () => ({
  getCompanionBridge: () => ({
    request: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      if (failure) throw failure;
      return reply;
    },
  }),
}));

const { handleEvidenceCommand } = await import("../src/commands/evidence-command");

function lastNotice(): string {
  const systems = workspace.chatMessages.filter((message) => message.role === "system");
  return systems[systems.length - 1]?.content ?? "";
}

describe("/evidence search and get", () => {
  beforeEach(() => {
    resetWorkspace();
    calls.length = 0;
    reply = {};
    failure = null;
  });

  afterEach(() => resetWorkspace());

  it("searches the complete query and renders ids, status, claim, and content", async () => {
    reply = {
      evidence: [
        {
          evidence_id: "evd-search-1",
          status: "supported",
          claim: "alloy X is stable",
          content: "The full measurement supports the claim.",
        },
      ],
      count: 1,
    };

    await handleEvidenceCommand("search alloy X   stability");

    expect(calls).toEqual([
      { method: "evidence.search", params: { query: "alloy X   stability", limit: 30 } },
    ]);
    expect(lastNotice()).toContain("evd-search-1");
    expect(lastNotice()).toContain("supported");
    expect(lastNotice()).toContain("claim: alloy X is stable");
    expect(lastNotice()).toContain("content: The full measurement supports the claim.");
  });

  it("gets one id and renders the full record including content and citation", async () => {
    reply = {
      evidence_id: "evd-full-1",
      project_id: "project-1",
      claim_id: "claim-1",
      source_type: "loop",
      source_id: "run-1",
      content: "Complete evidence content\nwith a second line.",
      content_uri: null,
      relevance_score: 0.875,
      citation: "doi:10.0000/example",
      status: "supported",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-02T00:00:00Z",
    };

    await handleEvidenceCommand("get evd-full-1");

    expect(calls).toEqual([
      { method: "evidence.get", params: { evidence_id: "evd-full-1" } },
    ]);
    expect(lastNotice()).toContain("Complete evidence content\\nwith a second line.");
    expect(lastNotice()).toContain("doi:10.0000/example");
    expect(lastNotice()).toContain('"relevance_score": 0.875');
    expect(lastNotice()).toContain('"source_id": "run-1"');
  });

  it("answers missing search text and ids locally without a bridge request", async () => {
    await handleEvidenceCommand("search   ");
    expect(lastNotice()).toContain("usage: /evidence search <query>");
    await handleEvidenceCommand("get   ");
    expect(lastNotice()).toContain("usage: /evidence get <evidence-id>");
    expect(calls).toEqual([]);
  });

  it("keeps empty searches and server errors explicit", async () => {
    reply = { evidence: [], count: 0 };
    await handleEvidenceCommand("search absent claim");
    expect(lastNotice()).toContain('no rows match "absent claim"');

    failure = new Error("evidence service unavailable");
    await handleEvidenceCommand("search absent claim");
    expect(lastNotice()).toContain("evidence failed: evidence service unavailable");
  });

  it("retains the existing status-filter list request", async () => {
    reply = {
      evidence: [{ evidence_id: "evd-list-1", status: "retracted", content: "retracted claim" }],
      count: 1,
    };

    await handleEvidenceCommand("retracted");

    expect(calls).toEqual([
      { method: "evidence.list", params: { status: "retracted", limit: 30 } },
    ]);
    expect(lastNotice()).toContain("evd-list-1");
    expect(lastNotice()).toContain("retracted claim");
  });
});
