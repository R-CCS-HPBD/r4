import { describe, expect, it } from "vitest";

import { createWorkflowClient } from "../../src/workflows/client";
import { WorkflowClientError, WorkflowOwnerRefusal } from "../../src/workflows/types";
import type { JsonRecord, WorkflowTransport } from "../../src/workflows/types";
import { EXECUTION_ID, FakeTransport, PROJECT, PRINCIPAL } from "./fixtures";

function client(transport: WorkflowTransport) {
  return createWorkflowClient({ transport, projectId: PROJECT, principal: PRINCIPAL });
}

function errorsBody(executionId = EXECUTION_ID, overrides: JsonRecord = {}): JsonRecord {
  return {
    status: "ok",
    execution: {
      execution_id: executionId,
      durable_job_id: null,
      server_only: { retained: true },
    },
    error_logs: [
      {
        timestamp: "2026-01-02T03:04:05Z",
        level: "ERROR",
        source: "step:extract",
        message: "extract failed",
        server_only: "retained",
      },
      {
        timestamp: "2026-01-02T03:04:06Z",
        level: "ERROR",
        source: "workflow",
        message: "workflow failed",
      },
    ],
    count: 2,
    response_only: { retained: true },
    ...overrides,
  };
}

describe("workflow execution errors", () => {
  it("reads an empty bounded page without inventing an execution or error row", async () => {
    const payload = errorsBody(EXECUTION_ID, { error_logs: [], count: 0 });
    const transport = new FakeTransport([
      {
        method: "GET",
        path: `/gw/workflows/executions/${EXECUTION_ID}/errors`,
        query: {},
        payload,
      },
    ]);

    const errors = await client(transport).errors(EXECUTION_ID);

    expect(errors).toMatchObject({ executionId: EXECUTION_ID, errorLogs: [], count: 0 });
    expect(errors.raw).toEqual(payload);
    expect(transport.calls).toHaveLength(1);
    expect(transport.remaining).toBe(0);
  });

  it("encodes the execution id, sends tail, and preserves typed and raw error rows", async () => {
    const executionId = "wf/failure + 1";
    const payload = errorsBody(executionId);
    const transport = new FakeTransport([
      {
        method: "GET",
        path: "/gw/workflows/executions/wf%2Ffailure%20%2B%201/errors",
        query: { tail: "2" },
        payload,
      },
    ]);

    const errors = await client(transport).errors(executionId, { tail: 2 });

    expect(errors.executionId).toBe(executionId);
    expect(errors.count).toBe(2);
    expect(errors.errorLogs).toHaveLength(2);
    expect(errors.errorLogs[0]).toMatchObject({
      timestamp: "2026-01-02T03:04:05Z",
      level: "ERROR",
      source: "step:extract",
      message: "extract failed",
    });
    expect(errors.errorLogs[0]?.raw).toEqual((payload.error_logs as JsonRecord[])[0]);
    expect(errors.errorLogs[1]).toMatchObject({ source: "workflow", message: "workflow failed" });
    expect(errors.raw).toEqual(payload);
    expect(transport.remaining).toBe(0);
  });

  it("uses WorkflowClientError for malformed responses", async () => {
    const malformed = [
      null,
      errorsBody(EXECUTION_ID, { execution: null }),
      errorsBody("another-execution"),
      errorsBody(EXECUTION_ID, { error_logs: {} }),
      errorsBody(EXECUTION_ID, { error_logs: [null], count: 1 }),
      errorsBody(EXECUTION_ID, {
        error_logs: [{ timestamp: "now", level: "ERROR", source: "workflow" }],
        count: 1,
      }),
      errorsBody(EXECUTION_ID, { count: 3 }),
      errorsBody(EXECUTION_ID, { count: null }),
    ];

    for (const payload of malformed) {
      const transport = new FakeTransport([
        { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/errors`, query: {}, payload },
      ]);
      const error = await client(transport).errors(EXECUTION_ID).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(WorkflowClientError);
      expect(error).toMatchObject({ name: "WorkflowClientError", code: "invalid_owner_response" });
    }
  });

  it("uses the existing malformed-json error path", async () => {
    const transport = new FakeTransport([
      {
        method: "GET",
        path: `/gw/workflows/executions/${EXECUTION_ID}/errors`,
        query: {},
        rawBody: "not-json",
      },
    ]);

    await expect(client(transport).errors(EXECUTION_ID)).rejects.toMatchObject({
      name: "WorkflowClientError",
      code: "invalid_owner_response",
    });
  });

  it("preserves a typed owner refusal", async () => {
    const transport = new FakeTransport([
      {
        method: "GET",
        path: `/gw/workflows/executions/${EXECUTION_ID}/errors`,
        query: { tail: "10" },
        status: 403,
        code: "workflowauth.forbidden",
        payload: { detail: "Execution belongs to another owner" },
      },
    ]);

    const error = await client(transport).errors(EXECUTION_ID, { tail: 10 }).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(WorkflowOwnerRefusal);
    expect(error).toMatchObject({
      status: 403,
      code: "workflowauth.forbidden",
      detail: "Execution belongs to another owner",
    });
    expect(transport.calls).toHaveLength(1);
  });

  it("does not synthesize a successful read from an HTTP failure", async () => {
    const transport = new FakeTransport([
      {
        method: "GET",
        path: `/gw/workflows/executions/${EXECUTION_ID}/errors`,
        query: {},
        status: 503,
        code: "workflow.unavailable",
        payload: errorsBody(),
      },
    ]);

    const error = await client(transport).errors(EXECUTION_ID).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(WorkflowOwnerRefusal);
    expect(error).toMatchObject({ status: 503, code: "workflow.unavailable" });
    expect(transport.calls).toHaveLength(1);
  });

  it("keeps tail inside the server bounds before transport", async () => {
    for (const tail of [0, -1, 1.5, Number.NaN]) {
      const transport = new FakeTransport();
      await expect(client(transport).errors(EXECUTION_ID, { tail })).rejects.toMatchObject({
        name: "WorkflowClientError",
        code: "invalid_error_tail",
      });
      expect(transport.calls).toEqual([]);
    }
  });

  it("forwards a positive tail without inventing a client-side upper bound", async () => {
    const transport = new FakeTransport([
      {
        method: "GET",
        path: `/gw/workflows/executions/${EXECUTION_ID}/errors`,
        query: { tail: "501" },
        payload: errorsBody(EXECUTION_ID, { error_logs: [], count: 0 }),
      },
    ]);

    await expect(client(transport).errors(EXECUTION_ID, { tail: 501 })).resolves.toMatchObject({ count: 0 });
    expect(transport.remaining).toBe(0);
  });
});
