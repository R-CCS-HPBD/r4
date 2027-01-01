/** D-18/B4 (#3365): schema, size and a bounded output list on the results card. */
import { describe, expect, test } from "bun:test";
import { wfResultsRows } from "../src/lib/mgmt-card-format";

const SHA = "a".repeat(64);
const LEGACY = {
  execution_id: "exec-1",
  status: "succeeded",
  artifacts: [{ name: "legacy-artifact" }],
  outputs: { steps: { prepare: {} }, final: "done" },
};
const LEGACY_ROWS = [
  { key: "execution", value: "exec-1" },
  { key: "status", value: "succeeded" },
  { key: "artifacts", value: "1 item(s)" },
  { key: "steps", value: "1 step result(s)" },
  { key: "final", value: "done" },
];

function manifest(count: number, extra: Record<string, unknown> = {}) {
  const outputs = Array.from({ length: count }, (_, i) => ({ bucket: "out", key: `runs/${i + 1}.csv` }));
  return { schema_version: "1.0", execution_id: "exec-1", outputs, ...extra };
}

function values(payload: unknown, key: string): string[] {
  return wfResultsRows(payload).filter((row) => row.key === key).map((row) => row.value);
}

describe("native result manifest rows", () => {
  test("a sibling result_manifest follows the unchanged legacy rows", () => {
    const outputs = [
      { bucket: "out", key: "a.csv", size_bytes: 128, checksum: { algorithm: "sha256", value: SHA, state: "verified" } },
      { bucket: "out", key: "b.csv", size_bytes: null, checksum: null },
      { bucket: "out", key: "empty.csv", size: 0 },
    ];
    expect(wfResultsRows({ ...LEGACY, result_manifest: manifest(0, { outputs }) })).toEqual([
      ...LEGACY_ROWS,
      { key: "manifest execution", value: "exec-1" },
      { key: "manifest schema", value: "1.0" },
      { key: "output 1", value: "out/a.csv" },
      { key: "size", value: "128 bytes" },
      { key: "sha256", value: SHA },
      { key: "verification", value: "verified" },
      { key: "output 2", value: "out/b.csv" },
      { key: "output 3", value: "out/empty.csv" },
      { key: "size", value: "0 bytes" },
    ]);
  });

  test("the manifest itself (workflow.results with native) shows its schema and execution once", () => {
    expect(wfResultsRows(manifest(1))).toEqual([
      { key: "execution", value: "exec-1" },
      { key: "manifest schema", value: "1.0" },
      { key: "output 1", value: "out/runs/1.csv" },
    ]);
  });

  test("a long manifest is cut at ten outputs with the remaining count", () => {
    for (const payload of [manifest(13), { ...LEGACY, result_manifest: manifest(13) }]) {
      expect(values(payload, "output 10")).toEqual(["out/runs/10.csv"]);
      expect(values(payload, "output 11")).toEqual([]);
      expect(values(payload, "more outputs")).toEqual(["3 not shown"]);
    }
    expect(values(manifest(10), "more outputs")).toEqual([]);
    // One page of a paged manifest: the total counts the other pages too.
    expect(values(manifest(10, { outputs_total: 250 }), "more outputs")).toEqual(["240 not shown"]);
  });

  test("without a usable result_manifest the rows are exactly the legacy ones", () => {
    for (const extra of [{}, { result_manifest: null }, { result_manifest: "x" }, { result_manifest: {} }]) {
      expect(wfResultsRows({ ...LEGACY, ...extra })).toEqual(LEGACY_ROWS);
    }
  });

  test("shows native result provenance and failure identity", () => {
    const native = manifest(1, {
      project_id: "project-a",
      job_id: "job-0001",
      attempt_id: "att-0002",
      attempt_no: 2,
      status: "failed",
      error: "segment failed",
      partial: true,
      models: Array.from({ length: 12 }, (_, i) => ({
        id: i === 0 ? "sam3" : `model-${i + 1}`,
        version: i === 0 ? "1.0.0" : `v${i + 1}`,
      })),
      inputs: Array.from({ length: 12 }, (_, i) => ({
        bucket: "in",
        key: `inputs/${i + 1}.txt`,
        parameter: "tiles",
        step: "prepare",
      })),
    });
    const nested = { ...LEGACY, result_manifest: native };

    for (const payload of [native, nested]) {
      expect(wfResultsRows(payload)).toContainEqual({ key: "project", value: "project-a" });
      expect(wfResultsRows(payload)).toContainEqual({ key: "job", value: "job-0001" });
      expect(wfResultsRows(payload)).toContainEqual({ key: "attempt", value: "att-0002" });
      expect(wfResultsRows(payload)).toContainEqual({ key: "attempt number", value: "2" });
      expect(wfResultsRows(payload)).toContainEqual({ key: "partial", value: "true" });
      expect(wfResultsRows(payload)).toContainEqual({ key: "model 1", value: "sam3 (version: 1.0.0)" });
      expect(values(payload, "model 11")).toEqual([]);
      expect(values(payload, "more models")).toEqual(["2 not shown"]);
      expect(values(payload, "input 10")).toEqual(["bucket=in key=inputs/10.txt parameter=tiles step=prepare"]);
      expect(values(payload, "input 11")).toEqual([]);
      expect(values(payload, "more inputs")).toEqual(["2 not shown"]);
      expect(wfResultsRows(payload)).toContainEqual({ key: "output 1", value: "out/runs/1.csv" });
    }
    expect(values(native, "status")).toEqual(["failed"]);
    expect(values(native, "error")).toEqual(["segment failed"]);
    expect(values(nested, "manifest status")).toEqual(["failed"]);
    expect(values(nested, "manifest error")).toEqual(["segment failed"]);
  });
});
