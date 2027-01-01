/** D-77: chunk children are facts of the run, beside its ordinary step graph. */

import { describe, expect, test } from "bun:test";
import { dagModel } from "../../src/shell2/viewers/dag-model";
import { dagLines } from "../../src/shell2/viewers/render-dag";
import type { Line } from "../../../r4-console-core/src/render/index";

const text = (line: Line): string => line.spans.map((one) => one.text).join("");

function detail(chunks?: unknown[]): unknown {
  return {
    execution: {
      execution_id: "wf-parent",
      workflow_name: "chunked-pipeline",
      status: "running",
      steps: [{ name: "scatter", status: "running" }],
      ...(chunks === undefined ? {} : { chunks }),
    },
  };
}

function model(value: unknown) {
  const result = dagModel(value);
  if ("error" in result) throw new Error(result.error);
  return result;
}

describe("D-77 chunk family", () => {
  test("fourteen children show twelve rows and an explicit two-child remainder", () => {
    const chunks = Array.from({ length: 14 }, (_, index) => ({
      index,
      execution_id: `wf-child-${index}`,
      durable_job_id: `job-${index}`,
      status: index % 2 === 0 ? "succeeded" : "running",
      items: index + 1,
      ...(index === 0 ? { input_manifest_digest: "sha256:manifest-zero" } : {}),
    }));
    const lines = dagLines(model(detail(chunks)), 180).map(text);

    expect(lines).toContain("chunks (child runs)");
    for (let index = 0; index < 12; index += 1) {
      const status = index % 2 === 0 ? "succeeded" : "running";
      const suffix = index === 0 ? " · job job-0 · manifest sha256:manifest-zero" : ` · job job-${index}`;
      expect(lines).toContain(`  #${index} · wf-child-${index} · ${status} · ${index + 1} item(s)${suffix}`);
    }
    expect(lines.some((line) => line.includes("wf-child-12"))).toBe(false);
    expect(lines.some((line) => line.includes("wf-child-13"))).toBe(false);
    expect(lines).toContain("  … 2 more chunk(s)");
    expect(lines[0]).toContain("wf-parent");
  });

  test("malformed entries are dropped individually without dropping valid siblings or steps", () => {
    const valid = {
      index: 4,
      execution_id: "wf-child-valid",
      durable_job_id: "job-valid",
      status: "succeeded",
      items: 3,
      input_manifest_digest: null,
    };
    const lines = dagLines(model(detail([
      null,
      "not a chunk",
      { ...valid, index: "4" },
      { ...valid, execution_id: "" },
      { ...valid, items: -1 },
      { ...valid, input_manifest_digest: 42 },
      valid,
    ])), 120).map(text);
    const body = lines.join("\n");

    expect(body).toContain("wf-child-valid");
    expect(body).toContain("job-valid");
    expect(body).toContain("scatter");
    expect(body).not.toContain("more chunk(s)");
    expect(lines.filter((line) => line.includes("wf-child-")).length).toBe(1);
  });

  test("a non-chunked run has no empty chunk section", () => {
    const result = model(detail());
    const body = dagLines(result, 100).map(text).join("\n");

    expect(result.chunks).toBeUndefined();
    expect(body).not.toContain("chunks (child runs)");
    expect(body).not.toContain("more chunk(s)");
    expect(body).toContain("scatter");
  });
});
