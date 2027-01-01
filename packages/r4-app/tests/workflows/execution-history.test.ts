import { describe, expect, it } from "vitest";

import { createWorkflowClient } from "../../src/workflows/client";
import { WorkflowOwnerRefusal } from "../../src/workflows/types";
import type { JsonRecord, WorkflowTransport } from "../../src/workflows/types";
import { FakeTransport, PRINCIPAL, PROJECT } from "./fixtures";

function client(transport: WorkflowTransport) {
  return createWorkflowClient({ transport, projectId: PROJECT, principal: PRINCIPAL });
}

function executionRow(overrides: JsonRecord = {}): JsonRecord {
  return {
    execution_id: "wf-history-1",
    workflow_name: "alignment",
    workflow_version: "1.2.3",
    user_id: PRINCIPAL,
    status: "failed",
    progress: 0.5,
    submitted_at: 100.25,
    started_at: 101.5,
    finished_at: 110.75,
    error: "synthetic failure",
    steps_done: 1,
    steps_total: 2,
    durable_job_id: "job-history-1",
    ...overrides,
  };
}

describe("workflow execution history", () => {
  it("reads an empty page without inventing another request or cursor", async () => {
    const transport = new FakeTransport([
      {
        method: "GET",
        path: "/gw/workflows/executions",
        query: {},
        payload: { status: "ok", count: 0, executions: [], next_cursor: null, summary: null },
      },
    ]);

    const page = await client(transport).executions();

    expect(page.executions).toEqual([]);
    expect(page.nextCursor).toBeNull();
    expect(page.raw).toMatchObject({ status: "ok", count: 0, summary: null });
    expect(transport.calls).toHaveLength(1);
    expect(transport.remaining).toBe(0);
  });

  it("sends filters and an opaque cursor, and preserves populated raw rows", async () => {
    const first = executionRow({ server_only: { retained: true } });
    const second = executionRow({
      execution_id: "wf-history-0",
      workflow_version: null,
      status: "submitted",
      progress: 0,
      submitted_at: 99,
      started_at: null,
      finished_at: null,
      error: null,
      steps_done: 0,
      durable_job_id: null,
    });
    const transport = new FakeTransport([
      {
        method: "GET",
        path: "/gw/workflows/executions",
        query: { user_id: "another-owner", status: "failed", limit: "25", cursor: "opaque.+/=" },
        payload: {
          status: "ok",
          count: 2,
          executions: [first, second],
          next_cursor: "next.opaque.+/=",
          summary: null,
        },
      },
    ]);

    const page = await client(transport).executions({
      userId: "another-owner",
      status: "failed",
      limit: 25,
      cursor: "opaque.+/=",
    });

    expect(page.nextCursor).toBe("next.opaque.+/=");
    expect(page.executions.map((row) => row.executionId)).toEqual(["wf-history-1", "wf-history-0"]);
    expect(page.executions[0]).toMatchObject({
      workflowName: "alignment",
      workflowVersion: "1.2.3",
      status: "failed",
      durableJobId: "job-history-1",
      submittedAt: 100.25,
      startedAt: 101.5,
      finishedAt: 110.75,
      stepsDone: 1,
      stepsTotal: 2,
    });
    expect(page.executions[0]?.raw).toEqual(first);
    expect(page.executions[1]).toMatchObject({
      workflowVersion: null,
      durableJobId: null,
      startedAt: null,
      finishedAt: null,
      error: null,
    });
    expect(transport.calls).toHaveLength(1);
    expect(transport.remaining).toBe(0);
  });

  it("uses the existing client-error path for malformed page shapes", async () => {
    const malformed = [
      { executions: {}, next_cursor: null },
      { executions: [null], next_cursor: null },
      { executions: [], next_cursor: 42 },
    ];

    for (const payload of malformed) {
      const transport = new FakeTransport([{ method: "GET", path: "/gw/workflows/executions", query: {}, payload }]);
      await expect(client(transport).executions()).rejects.toMatchObject({
        name: "WorkflowClientError",
        code: "invalid_owner_response",
      });
    }
  });

  it("preserves a typed owner refusal for an execution-list read", async () => {
    const transport = new FakeTransport([
      {
        method: "GET",
        path: "/gw/workflows/executions",
        query: { user_id: "another-owner" },
        status: 403,
        code: "workflow_owner_forbidden",
        payload: { detail: "Only an administrator may select another owner" },
      },
    ]);

    const error = await client(transport).executions({ userId: "another-owner" }).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(WorkflowOwnerRefusal);
    expect(error).toMatchObject({
      status: 403,
      code: "workflow_owner_forbidden",
      detail: "Only an administrator may select another owner",
    });
    expect(transport.calls).toHaveLength(1);
  });
});
