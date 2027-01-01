// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";

const gatewayFetchMock = mock(async (_path: string) => jsonResponse({ workflows: [] }));
mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock }));

const { listWorkflows } = await import("./workflowCatalog");

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  gatewayFetchMock.mockClear();
});

describe("workflows the caller may run", () => {
  test("lists one entry per name from the gateway's catalog", async () => {
    gatewayFetchMock.mockImplementation(async () => jsonResponse({
      status: "ok",
      count: 4,
      workflows: [
        { name: "steplane_two_step_fixture", version: "1.0.0", description: "Two-step fixture", versions: ["1.0.0", "0.9.0"] },
        { name: "media-review", version: 2 },
        { name: "steplane_two_step_fixture", version: "0.9.0" },
        { description: "no name" },
        "junk",
      ],
    }));

    expect(await listWorkflows()).toEqual([
      { name: "steplane_two_step_fixture", version: "1.0.0", description: "Two-step fixture", versions: ["1.0.0", "0.9.0"] },
      { name: "media-review", version: "", description: "", versions: [] },
    ]);
    expect(gatewayFetchMock).toHaveBeenCalledWith("/gw/workflows");
  });

  test("an empty catalog is an empty list, not an error", async () => {
    gatewayFetchMock.mockImplementation(async () => jsonResponse({ status: "ok", workflows: [] }));

    expect(await listWorkflows()).toEqual([]);
  });

  test("fails on a refused, unreadable or malformed answer", async () => {
    gatewayFetchMock.mockImplementation(async () => jsonResponse({ detail: "no" }, 503));
    await expect(listWorkflows()).rejects.toThrow("Workflow list request failed: 503");

    gatewayFetchMock.mockImplementation(async () => new Response("{", { status: 200 }));
    await expect(listWorkflows()).rejects.toThrow("Malformed workflow list: invalid JSON");

    for (const payload of [null, [], { status: "ok" }, { workflows: {} }]) {
      gatewayFetchMock.mockImplementation(async () => jsonResponse(payload));
      await expect(listWorkflows()).rejects.toThrow("Malformed workflow list: 'workflows' must be a list");
    }
  });
});
