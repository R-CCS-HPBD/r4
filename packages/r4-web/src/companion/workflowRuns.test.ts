// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import {
  commitWorkflow,
  planWorkflow,
  type WorkflowCommitResult,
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
