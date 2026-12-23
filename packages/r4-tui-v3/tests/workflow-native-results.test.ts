/** D-18/B4: native workflow result manifests on the existing results card. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { dispatchSlashCommand } from "../src/commands/slash";
import { setCompanionBridgeForTests } from "../src/bridge/jsonl-client";
import { setDemoMode } from "../src/lib/console-mode";
import { wfResultsRows } from "../src/lib/mgmt-card-format";
import { cardLines } from "../src/shell2/commands/output";
import { resetWorkspace, workspace } from "../src/stores";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const MANIFEST = {
  schema_version: "1.0",
  execution_id: "exec-native",
  status: "succeeded",
  outputs: [
    {
      bucket: "example-output",
      key: "runs/exec-native/final.csv",
      role: "final",
      version: "version-1",
      etag: "etag-final",
      media_type: "text/csv",
      checksum: { algorithm: "sha256", value: SHA_A, state: "verified" },
    },
    {
      bucket: "example-output",
      key: "runs/exec-native/model.json",
      role: "step_output",
      version: null,
      etag: null,
      media_type: "application/json",
      checksum: { algorithm: "sha256", value: SHA_B },
      verification: { status: "pending" },
    },
  ],
  steps: [{ name: "prepare", status: "succeeded" }],
};

type Call = { method: string; params: Record<string, unknown> };

function fakeResultsBridge(payload: unknown): Call[] {
  const calls: Call[] = [];
  setCompanionBridgeForTests({
    request: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === "workflow.results") return payload;
      throw new Error(`unexpected bridge method: ${method}`);
    },
  } as never);
  return calls;
}

function resultCard() {
  return workspace.chatMessages.find((message) => message.mgmtCard?.type === "wf-results")?.mgmtCard;
}

beforeEach(() => {
  resetWorkspace();
  setDemoMode(false);
});

afterEach(() => {
  setCompanionBridgeForTests(null);
  resetWorkspace();
});

describe("/workflow results native manifests", () => {
  test("requests the native manifest by default and puts it on the existing card", async () => {
    const calls = fakeResultsBridge(MANIFEST);

    expect(await dispatchSlashCommand("/workflow results exec-native")).toEqual({ kind: "handled" });

    expect(calls).toEqual([
      { method: "workflow.results", params: { execution_id: "exec-native", native: true } },
    ]);
    expect(resultCard()?.payload).toEqual(MANIFEST);
  });

  test("formats output identities, metadata, checksums and verification, not step results", () => {
    const rows = wfResultsRows(MANIFEST);
    expect(rows).toContainEqual({ key: "output 1", value: "example-output/runs/exec-native/final.csv" });
    expect(rows).toContainEqual({ key: "role", value: "final" });
    expect(rows).toContainEqual({ key: "version", value: "version-1" });
    expect(rows).toContainEqual({ key: "etag", value: "etag-final" });
    expect(rows).toContainEqual({ key: "media type", value: "text/csv" });
    expect(rows).toContainEqual({ key: "sha256", value: SHA_A });
    expect(rows).toContainEqual({ key: "verification", value: "verified" });
    expect(rows).toContainEqual({ key: "output 2", value: "example-output/runs/exec-native/model.json" });
    expect(rows).toContainEqual({ key: "media type", value: "application/json" });
    expect(rows).toContainEqual({ key: "sha256", value: SHA_B });
    expect(rows).toContainEqual({ key: "verification", value: "pending" });
    expect(rows.some((row) => row.key === "steps" || row.key === "final")).toBe(false);

    const lines = cardLines("wf-results", MANIFEST);
    expect(lines).toContain("output 1: example-output/runs/exec-native/final.csv");
    expect(lines).toContain(`sha256: ${SHA_A}`);
    expect(lines).toContain("verification: verified");
  });

  test("renders manifest-level checksums and verification without a new fetch path", () => {
    const rows = wfResultsRows({
      schema_version: "1.0",
      execution_id: "exec-summary",
      outputs: [{ bucket: "example-output", key: "runs/exec-summary/result.csv" }],
      checksums: { "runs/exec-summary/result.csv": `sha256:${SHA_A}` },
      verification: { status: "verified", checked: true },
    });

    expect(rows).toContainEqual({ key: "output 1", value: "example-output/runs/exec-summary/result.csv" });
    expect(rows).toContainEqual({ key: "sha256", value: SHA_A });
    expect(rows).toContainEqual({ key: "verification", value: "verified" });
  });

  test("an explicit legacy option keeps the old request and step/final rendering", async () => {
    const legacy = {
      execution_id: "exec-legacy",
      status: "succeeded",
      artifacts: [{ key: "artifact.json" }],
      outputs: { steps: { prepare: { output_keys: ["prepare.json"] } }, final: { answer: 42 } },
    };
    const calls = fakeResultsBridge(legacy);

    expect(await dispatchSlashCommand("/workflow results exec-legacy --legacy")).toEqual({ kind: "handled" });

    expect(calls).toEqual([{ method: "workflow.results", params: { execution_id: "exec-legacy" } }]);
    expect(wfResultsRows(legacy)).toEqual([
      { key: "execution", value: "exec-legacy" },
      { key: "status", value: "succeeded" },
      { key: "artifacts", value: "1 item(s)" },
      { key: "steps", value: "1 step result(s)" },
      { key: "final", value: '{"answer":42}' },
    ]);
    expect(wfResultsRows({ outputs: [{ key: "artifact.json" }] })).toEqual([
      { key: "outputs", value: "1 item(s)" },
    ]);
  });
});
