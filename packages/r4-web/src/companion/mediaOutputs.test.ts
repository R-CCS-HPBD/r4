// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import {
  fetchExecutionOutputs,
  fetchRecentExecutions,
  type ExecutionOutputsManifest,
  type RecentExecution,
} from "./mediaOutputs";

const gatewayFetchMock = mock(async (_path: string) => jsonResponse({}));
mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock }));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  gatewayFetchMock.mockClear();
  gatewayFetchMock.mockImplementation(async () => jsonResponse({}));
});

describe("workflow execution outputs", () => {
  test("fetches a populated manifest without losing provenance or playback candidates", async () => {
    const manifest: ExecutionOutputsManifest = {
      status: "ok",
      execution_id: "wf/1 ?#%",
      execution_status: "succeeded",
      outputs_source: "run_record",
      outputs: [
        {
          step: "detect",
          bucket: "project-output",
          key: "runs/wf-1/detect/clip.mp4",
          size: 42,
          provenance: {
            source_kind: "step_output",
            sha256: "abc123",
            evidence: { workflow_step: "detect" },
          },
          playback_candidates: [
            {
              bucket: "project-output",
              key: "runs/wf-1/detect/clip.mp4",
              kind: "original",
            },
            {
              bucket: "project-output",
              key: "runs/wf-1/detect/clip.webm",
              kind: "review",
            },
          ],
        },
        {
          step: "report",
          bucket: "project-output",
          key: "runs/wf-1/report/result.json",
          size: null,
          provenance: null,
        },
      ],
    };
    gatewayFetchMock.mockImplementation(async () => jsonResponse(manifest));

    const result = await fetchExecutionOutputs("wf/1 ?#%");

    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
    expect(gatewayFetchMock).toHaveBeenCalledWith(
      "/gw/workflows/executions/wf%2F1%20%3F%23%25/outputs",
    );
    expect(result).toEqual(manifest);
    expect(result.outputs[0]?.provenance).toEqual(manifest.outputs[0]?.provenance);
    expect(result.outputs[0]?.playback_candidates).toEqual(
      manifest.outputs[0]?.playback_candidates,
    );
  });

  test("returns an empty manifest", async () => {
    const manifest: ExecutionOutputsManifest = {
      execution_id: "wf-empty",
      execution_status: null,
      outputs_source: "provenance",
      outputs: [],
    };
    gatewayFetchMock.mockImplementation(async () => jsonResponse(manifest));

    await expect(fetchExecutionOutputs("wf-empty")).resolves.toEqual(manifest);
  });

  const malformedPayloads: Array<[string, unknown]> = [
    ["a null manifest", null],
    ["an array manifest", []],
    ["a missing execution id", { execution_status: "succeeded", outputs_source: "run_record", outputs: [] }],
    ["a null execution id", { execution_id: null, execution_status: "succeeded", outputs_source: "run_record", outputs: [] }],
    ["a non-string execution id", { execution_id: 42, execution_status: "succeeded", outputs_source: "run_record", outputs: [] }],
    ["a missing execution status", { execution_id: "wf-1", outputs_source: "run_record", outputs: [] }],
    ["a missing outputs source", { execution_id: "wf-1", execution_status: "succeeded", outputs: [] }],
    ["non-list outputs", { execution_id: "wf-1", execution_status: "succeeded", outputs_source: "run_record", outputs: {} }],
    ["a non-object output", { execution_id: "wf-1", execution_status: "succeeded", outputs_source: "run_record", outputs: ["output"] }],
    ["an incomplete output", { execution_id: "wf-1", execution_status: "succeeded", outputs_source: "run_record", outputs: [{ step: "detect" }] }],
    ["a non-numeric output size", { execution_id: "wf-1", execution_status: "succeeded", outputs_source: "run_record", outputs: [{ step: "detect", bucket: "bucket", key: "key", size: "42" }] }],
    ["non-object provenance", { execution_id: "wf-1", execution_status: "succeeded", outputs_source: "run_record", outputs: [{ step: "detect", bucket: "bucket", key: "key", provenance: [] }] }],
    ["null playback candidates", { execution_id: "wf-1", execution_status: "succeeded", outputs_source: "run_record", outputs: [{ step: "detect", bucket: "bucket", key: "key", playback_candidates: null }] }],
    ["non-list playback candidates", { execution_id: "wf-1", execution_status: "succeeded", outputs_source: "run_record", outputs: [{ step: "detect", bucket: "bucket", key: "key", playback_candidates: {} }] }],
    ["a non-object playback candidate", { execution_id: "wf-1", execution_status: "succeeded", outputs_source: "run_record", outputs: [{ step: "detect", bucket: "bucket", key: "key", playback_candidates: ["candidate"] }] }],
    ["a malformed playback candidate field", { execution_id: "wf-1", execution_status: "succeeded", outputs_source: "run_record", outputs: [{ step: "detect", bucket: "bucket", key: "key", playback_candidates: [{ bucket: 42 }] }] }],
    ["non-string evidence keys", { execution_id: "wf-1", execution_status: "succeeded", outputs_source: "run_record", outputs: [{ step: "detect", bucket: "bucket", key: "key", evidence_keys: "evidence-key" }] }],
    ["non-string evidence key entries", { execution_id: "wf-1", execution_status: "succeeded", outputs_source: "run_record", outputs: [{ step: "detect", bucket: "bucket", key: "key", evidence_keys: ["evidence-key", 42] }] }],
  ];

  for (const [name, payload] of malformedPayloads) {
    test(`rejects ${name}`, async () => {
      gatewayFetchMock.mockImplementation(async () => jsonResponse(payload));

      await expect(fetchExecutionOutputs("wf-1")).rejects.toThrow(
        "Malformed workflow outputs manifest",
      );
    });
  }

  test("requires a string execution id in workflow output manifests", async () => {
    const validManifest = {
      execution_id: "wf-1",
      execution_status: null,
      outputs_source: "run_record",
      outputs: [],
    };
    const invalidPayloads = [
      { execution_status: null, outputs_source: "run_record", outputs: [] },
      { ...validManifest, execution_id: null },
      { ...validManifest, execution_id: 42 },
    ];

    for (const payload of invalidPayloads) {
      gatewayFetchMock.mockImplementation(async () => jsonResponse(payload));

      await expect(fetchExecutionOutputs("wf-1")).rejects.toThrow(
        "Malformed workflow outputs manifest: manifest 'execution_id' must be a string",
      );
    }

    gatewayFetchMock.mockImplementation(async () => jsonResponse(validManifest));

    const result = await fetchExecutionOutputs("wf-1");
    expect(result.execution_id).toBe("wf-1");
  });

  test("rejects invalid JSON", async () => {
    gatewayFetchMock.mockImplementation(async () => new Response("{", { status: 200 }));

    await expect(fetchExecutionOutputs("wf-1")).rejects.toThrow(
      "Malformed workflow outputs manifest: invalid JSON",
    );
  });

  test("surfaces gateway HTTP errors", async () => {
    gatewayFetchMock.mockImplementation(async () => jsonResponse({ detail: "missing" }, 404));

    await expect(fetchExecutionOutputs("wf-1")).rejects.toThrow(
      "Workflow outputs request failed: 404",
    );
  });
});

describe("recent execution list", () => {
  test("fetches the no-filter list and preserves server-provided execution rows", async () => {
    const executions: RecentExecution[] = [
      {
        execution_id: "execution-2",
        status: "running",
        workflow_name: "server-workflow",
        submitted_at: 123.5,
      },
      { execution_id: "execution-1", status: null },
      { execution_id: "execution-3" },
    ];
    gatewayFetchMock.mockImplementation(async () => jsonResponse({
      status: "ok",
      count: executions.length,
      executions,
      next_cursor: null,
    }));

    await expect(fetchRecentExecutions()).resolves.toEqual(executions);
    expect(gatewayFetchMock).toHaveBeenCalledWith("/gw/workflows/executions");
  });

  test("returns an empty recent execution list", async () => {
    gatewayFetchMock.mockImplementation(async () => jsonResponse({
      status: "ok",
      count: 0,
      executions: [],
    }));

    await expect(fetchRecentExecutions()).resolves.toEqual([]);
  });

  test("rejects a bare array and malformed recent execution rows", async () => {
    const invalidPayloads: unknown[] = [
      [],
      null,
      {},
      { executions: {} },
      { executions: [null] },
      { executions: [{}] },
      { executions: [{ execution_id: 1, status: "running" }] },
      { executions: [{ execution_id: "execution-1", status: 1 }] },
    ];
    for (const payload of invalidPayloads) {
      gatewayFetchMock.mockImplementation(async () => jsonResponse(payload));

      await expect(fetchRecentExecutions()).rejects.toThrow(
        "Malformed workflow execution list:",
      );
    }
  });

  test("rejects invalid recent execution list JSON", async () => {
    gatewayFetchMock.mockImplementation(async () => new Response("{", { status: 200 }));

    await expect(fetchRecentExecutions()).rejects.toThrow(
      "Malformed workflow execution list: invalid JSON",
    );
  });

  test("surfaces recent execution list HTTP errors", async () => {
    gatewayFetchMock.mockImplementation(async () => jsonResponse({ detail: "unavailable" }, 503));

    await expect(fetchRecentExecutions()).rejects.toThrow(
      "Workflow execution list request failed: 503",
    );
  });
});
