// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { cancelChunkedRun, committedChunks, fetchChunkedRun, plannedChunks } from "./workflowBatch";

const gatewayFetchMock = mock(async (_path: string, _init?: RequestInit) => new Response("{}"));
mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock }));

const chunk = { index: 0, execution_id: "wf-c0", durable_job_id: "job-c0", status: "running", items: 2 };

function answer(body: unknown, status = 200) {
  gatewayFetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status }));
}

beforeEach(() => gatewayFetchMock.mockClear());

describe("chunked runs", () => {
  test("reads the split only from the server's plan", () => {
    expect(plannedChunks({ input_manifest: { chunks: [200, 200, 50] } })).toEqual([200, 200, 50]);
    for (const plan of [null, {}, { input_manifest: null }, { input_manifest: { items: [] } }]) {
      expect(plannedChunks(plan)).toBeNull();
    }
  });

  test("reads the chunks of a commit, and none from a server without them", () => {
    expect(committedChunks({ status: "ok", execution_id: "wf-p", chunks: [chunk] })).toEqual({
      execution_id: "wf-p", status: null, chunks: [chunk],
    });
    expect(committedChunks({ status: "ok", execution_id: "wf-p" })).toBeNull();
    expect(committedChunks(null)).toBeNull();
  });

  test("fetches the parent's status through the encoded gateway route", async () => {
    answer({ status: "ok", execution: { execution_id: "wf/p", status: "running", chunks: [chunk] } });
    expect(await fetchChunkedRun("wf/p")).toEqual({
      execution_id: "wf/p", status: "running", chunks: [chunk],
    });
    expect(gatewayFetchMock.mock.calls[0][0]).toBe("/gw/workflows/executions/wf%2Fp");
  });

  test("cancels only the parent through the encoded gateway route", async () => {
    answer({ status: "ok" }, 202);
    await cancelChunkedRun("wf/p");
    expect(gatewayFetchMock.mock.calls).toEqual([
      ["/gw/workflows/executions/wf%2Fp/cancel", { method: "POST" }],
    ]);
  });

  test("names a refused cancellation", async () => {
    answer({}, 409);
    await expect(cancelChunkedRun("wf-p")).rejects.toThrow(
      "Workflow cancellation request failed: 409",
    );
  });

  test("names a refused or unreadable status", async () => {
    answer({}, 404);
    await expect(fetchChunkedRun("wf-p")).rejects.toThrow("Workflow status request failed: 404");
    answer({ execution: { execution_id: "wf-p", status: "running" } });
    await expect(fetchChunkedRun("wf-p")).rejects.toThrow("no chunks");
  });
});
