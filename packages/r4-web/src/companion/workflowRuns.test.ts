// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import {
  commitWorkflow,
  fetchWorkflowErrors,
  fetchWorkflowLogs,
  planWorkflow,
  type WorkflowCommitResult,
  type WorkflowErrors,
  type WorkflowLogs,
  type WorkflowPlan,
} from "./workflowRuns";

const gatewayFetchMock = mock(async (_path: string, _init?: RequestInit) => jsonResponse({}));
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

describe("workflow plan and commit", () => {
  test("plans through the encoded gateway route and preserves the response for review", async () => {
    const name = "team/workflow ?#%";
    const input = {
      parameters: { selection: ["bucket/a.txt"], threads: 4 },
      dry_run: true,
    };
    const plan: WorkflowPlan = {
      plan_id: "plan-1",
      workflow_name: name,
      parameters: input.parameters,
      steps: [{ id: "render", status: "pending" }],
    };
    gatewayFetchMock.mockImplementation(async () => jsonResponse(plan));

    const result = await planWorkflow(name, input);

    expect(result).toEqual(plan);
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = gatewayFetchMock.mock.calls[0];
    expect(path).toBe(`/gw/workflows/${encodeURIComponent(name)}/plan`);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(init?.body as string)).toEqual(input);
  });

  test("commits only on explicit request and sends the reviewed plan with auto=false", async () => {
    const name = "team/workflow ?#%";
    const plan: WorkflowPlan = {
      plan_id: "plan-1",
      auto: true,
      nested: { immutable: ["reviewed"] },
    };
    const committed: WorkflowCommitResult = {
      execution_id: "execution-1",
      status: "submitted",
    };
    gatewayFetchMock.mockImplementation(async () => jsonResponse(committed));

    const result = await commitWorkflow(name, plan);

    expect(result).toEqual(committed);
    expect(plan).toEqual({ plan_id: "plan-1", auto: true, nested: { immutable: ["reviewed"] } });
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = gatewayFetchMock.mock.calls[0];
    expect(path).toBe(`/gw/workflows/${encodeURIComponent(name)}/commit`);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(init?.body as string)).toEqual({ ...plan, auto: false });
  });

  test("surfaces plan HTTP errors", async () => {
    gatewayFetchMock.mockImplementation(async () => jsonResponse({ detail: "invalid" }, 400));

    await expect(planWorkflow("workflow", {})).rejects.toThrow(
      "Workflow plan request failed: 400",
    );
  });

  test("surfaces commit HTTP errors", async () => {
    gatewayFetchMock.mockImplementation(async () => jsonResponse({ detail: "conflict" }, 409));

    await expect(commitWorkflow("workflow", { plan_id: "plan-1" })).rejects.toThrow(
      "Workflow commit request failed: 409",
    );
  });

  test("rejects invalid plan JSON", async () => {
    gatewayFetchMock.mockImplementation(async () => new Response("{", { status: 200 }));

    await expect(planWorkflow("workflow", {})).rejects.toThrow(
      "Malformed workflow plan response: invalid JSON",
    );
  });

  test("rejects invalid commit JSON", async () => {
    gatewayFetchMock.mockImplementation(async () => new Response("{", { status: 200 }));

    await expect(commitWorkflow("workflow", { plan_id: "plan-1" })).rejects.toThrow(
      "Malformed workflow commit response: invalid JSON",
    );
  });
});

describe("workflow diagnostics", () => {
  test("reads workflow diagnostics through the gateway", async () => {
    const executionId = "execution/one ?#%";
    const errors: WorkflowErrors = {
      execution_id: executionId,
      errors: [{ step: "align", error: "failed" }],
    };
    const logs: WorkflowLogs = {
      execution_id: executionId,
      logs: [{ step: "align", lines: ["started", "failed"] }],
    };
    gatewayFetchMock
      .mockImplementationOnce(async () => jsonResponse(errors))
      .mockImplementationOnce(async () => jsonResponse(logs));

    await expect(fetchWorkflowErrors(executionId, 25)).resolves.toEqual(errors);
    await expect(fetchWorkflowLogs(executionId, 10)).resolves.toEqual(logs);

    const encodedId = encodeURIComponent(executionId);
    expect(gatewayFetchMock).toHaveBeenNthCalledWith(
      1,
      `/gw/workflows/executions/${encodedId}/errors?tail=25`,
    );
    expect(gatewayFetchMock).toHaveBeenNthCalledWith(
      2,
      `/gw/workflows/executions/${encodedId}/logs?tail=10`,
    );
  });

  test("uses the bounded default tail for diagnostics reads", async () => {
    await fetchWorkflowErrors("execution-1");
    await fetchWorkflowLogs("execution-1");

    expect(gatewayFetchMock).toHaveBeenNthCalledWith(
      1,
      "/gw/workflows/executions/execution-1/errors?tail=50",
    );
    expect(gatewayFetchMock).toHaveBeenNthCalledWith(
      2,
      "/gw/workflows/executions/execution-1/logs?tail=50",
    );
  });

  test("surfaces diagnostics HTTP errors", async () => {
    gatewayFetchMock
      .mockImplementationOnce(async () => jsonResponse({ detail: "denied" }, 403))
      .mockImplementationOnce(async () => jsonResponse({ detail: "missing" }, 404));

    await expect(fetchWorkflowErrors("execution-1")).rejects.toThrow(
      "Workflow errors request failed: 403",
    );
    await expect(fetchWorkflowLogs("execution-1")).rejects.toThrow(
      "Workflow logs request failed: 404",
    );
  });

  test("rejects invalid diagnostics JSON", async () => {
    gatewayFetchMock
      .mockImplementationOnce(async () => new Response("{", { status: 200 }))
      .mockImplementationOnce(async () => new Response("{", { status: 200 }));

    await expect(fetchWorkflowErrors("execution-1")).rejects.toThrow(
      "Malformed workflow errors response: invalid JSON",
    );
    await expect(fetchWorkflowLogs("execution-1")).rejects.toThrow(
      "Malformed workflow logs response: invalid JSON",
    );
  });
});
