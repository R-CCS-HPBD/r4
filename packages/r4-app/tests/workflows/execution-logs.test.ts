import { describe, expect, it } from "vitest";

import { createWorkflowClient } from "../../src/workflows/client";
import { WorkflowClientError, WorkflowOwnerRefusal } from "../../src/workflows/types";
import type { JsonRecord, WorkflowTransport } from "../../src/workflows/types";
import { EXECUTION_ID, FakeTransport, PROJECT, PRINCIPAL } from "./fixtures";

function client(transport: WorkflowTransport) {
  return createWorkflowClient({ transport, projectId: PROJECT, principal: PRINCIPAL });
}

function logsBody(executionId = EXECUTION_ID, overrides: JsonRecord = {}): JsonRecord {
  return {
    status: "ok",
    execution: {
      execution_id: executionId,
      durable_job_id: null,
      server_only: { retained: true },
    },
    logs: [
      {
        timestamp: "2026-01-02T03:04:05Z",
        level: "INFO",
        source: "step:extract",
        message: "extract started",
        server_only: "retained",
      },
      {
        timestamp: "2026-01-02T03:04:06Z",
        level: "INFO",
        source: "workflow",
        message: "workflow running",
      },
    ],
    count: 2,
    response_only: { retained: true },
    ...overrides,
  };
}

describe("workflow execution logs", () => {
  it("reads an empty bounded page without inventing an execution or log row", async () => {
    const payload = logsBody(EXECUTION_ID, { logs: [], count: 0 });
    const transport = new FakeTransport([
      {
        method: "GET",
        path: `/gw/workflows/executions/${EXECUTION_ID}/logs`,
        query: {},
        payload,
      },
    ]);

    const logs = await client(transport).logs(EXECUTION_ID);

    expect(logs).toMatchObject({ executionId: EXECUTION_ID, logs: [], count: 0 });
    expect(logs.raw).toEqual(payload);
    expect(transport.calls).toHaveLength(1);
    expect(transport.remaining).toBe(0);
  });

  it("encodes the execution id, sends tail, and preserves typed and raw log rows", async () => {
    const executionId = "wf/run + 1";
    const payload = logsBody(executionId);
    const transport = new FakeTransport([
      {
        method: "GET",
        path: "/gw/workflows/executions/wf%2Frun%20%2B%201/logs",
        query: { tail: "2" },
        payload,
      },
    ]);

    const logs = await client(transport).logs(executionId, { tail: 2 });

    expect(logs.executionId).toBe(executionId);
    expect(logs.count).toBe(2);
    expect(logs.logs).toHaveLength(2);
    expect(logs.logs[0]).toMatchObject({
      timestamp: "2026-01-02T03:04:05Z",
      level: "INFO",
      source: "step:extract",
      message: "extract started",
    });
    expect(logs.logs[0]?.raw).toEqual((payload.logs as JsonRecord[])[0]);
    expect(logs.logs[1]).toMatchObject({ source: "workflow", message: "workflow running" });
    expect(logs.raw).toEqual(payload);
    expect(transport.remaining).toBe(0);
  });

  it("uses WorkflowClientError for malformed responses", async () => {
    const malformed = [
      null,
      logsBody(EXECUTION_ID, { execution: null }),
      logsBody("another-execution"),
      logsBody(EXECUTION_ID, { logs: {} }),
      logsBody(EXECUTION_ID, { logs: [null], count: 1 }),
      logsBody(EXECUTION_ID, {
        logs: [{ timestamp: "now", level: "INFO", source: "workflow" }],
        count: 1,
      }),
      logsBody(EXECUTION_ID, { count: 3 }),
      logsBody(EXECUTION_ID, { count: null }),
    ];

    for (const payload of malformed) {
      const transport = new FakeTransport([
        { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/logs`, query: {}, payload },
      ]);
      const error = await client(transport).logs(EXECUTION_ID).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(WorkflowClientError);
      expect(error).toMatchObject({ name: "WorkflowClientError", code: "invalid_owner_response" });
    }
  });

  it("uses the existing malformed-json error path", async () => {
    const transport = new FakeTransport([
      {
        method: "GET",
        path: `/gw/workflows/executions/${EXECUTION_ID}/logs`,
        query: {},
        rawBody: "not-json",
      },
    ]);

    await expect(client(transport).logs(EXECUTION_ID)).rejects.toMatchObject({
      name: "WorkflowClientError",
      code: "invalid_owner_response",
    });
  });

  it("preserves a typed owner refusal", async () => {
    const transport = new FakeTransport([
      {
        method: "GET",
        path: `/gw/workflows/executions/${EXECUTION_ID}/logs`,
        query: { tail: "10" },
        status: 403,
        code: "workflowauth.forbidden",
        payload: { detail: "Execution belongs to another owner" },
      },
    ]);

    const error = await client(transport).logs(EXECUTION_ID, { tail: 10 }).catch((reason: unknown) => reason);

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
        path: `/gw/workflows/executions/${EXECUTION_ID}/logs`,
        query: {},
        status: 503,
        code: "workflow.unavailable",
        payload: logsBody(),
      },
    ]);

    const error = await client(transport).logs(EXECUTION_ID).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(WorkflowOwnerRefusal);
    expect(error).toMatchObject({ status: 503, code: "workflow.unavailable" });
    expect(transport.calls).toHaveLength(1);
  });

  it("keeps tail inside the server bounds before transport", async () => {
    for (const tail of [0, -1, 1.5, Number.NaN]) {
      const transport = new FakeTransport();
      await expect(client(transport).logs(EXECUTION_ID, { tail })).rejects.toMatchObject({
        name: "WorkflowClientError",
        code: "invalid_log_tail",
      });
      expect(transport.calls).toEqual([]);
    }
  });

  it("forwards a positive tail without inventing a client-side upper bound", async () => {
    const transport = new FakeTransport([
      {
        method: "GET",
        path: `/gw/workflows/executions/${EXECUTION_ID}/logs`,
        query: { tail: "501" },
        payload: logsBody(EXECUTION_ID, { logs: [], count: 0 }),
      },
    ]);

    await expect(client(transport).logs(EXECUTION_ID, { tail: 501 })).resolves.toMatchObject({ count: 0 });
    expect(transport.remaining).toBe(0);
  });
});
