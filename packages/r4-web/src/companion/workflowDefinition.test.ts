// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import {
  fetchWorkflowPackage,
  fetchWorkflowSelection,
  type WorkflowSelection,
} from "./workflowDefinition";

const gatewayFetchMock = mock(async (_path: string) => jsonResponse({ steps: [] }));
mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock }));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  gatewayFetchMock.mockClear();
  gatewayFetchMock.mockImplementation(async () => jsonResponse({ steps: [] }));
});

describe("registered workflow selection declarations", () => {
  test("fetches the registered workflow selection declaration", async () => {
    const selection: WorkflowSelection = {
      param: "videos",
      form: "refs",
      accept: [".mp4", ".mov"],
      max_items: 8,
      max_total_bytes: 1_000_000,
      mode: "chunked",
      chunk_items: 2,
    };
    gatewayFetchMock.mockImplementation(async () =>
      jsonResponse({ workflow_name: "media", steps: [], selection }),
    );

    const result = await fetchWorkflowSelection("media", "2.1.0");

    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
    expect(gatewayFetchMock).toHaveBeenCalledWith("/gw/workflows/media/package?version=2.1.0");
    expect(result).toEqual(selection);
  });

  test("returns null only when the package has no selection declaration", async () => {
    const result = await fetchWorkflowSelection("media/workflow ?#%");

    expect(gatewayFetchMock).toHaveBeenCalledWith(
      "/gw/workflows/media%2Fworkflow%20%3F%23%25/package",
    );
    expect(result).toBeNull();
  });

  test("surfaces gateway HTTP errors", async () => {
    gatewayFetchMock.mockImplementation(async () => jsonResponse({ detail: "missing" }, 404));

    await expect(fetchWorkflowSelection("media")).rejects.toThrow(
      "Workflow definition package request failed: 404",
    );
  });

  test("rejects invalid package JSON", async () => {
    gatewayFetchMock.mockImplementation(async () => new Response("{", { status: 200 }));

    await expect(fetchWorkflowSelection("media")).rejects.toThrow(
      "Malformed workflow definition package: invalid JSON",
    );
  });

  test("rejects malformed packages and selection declarations", async () => {
    for (const payload of [null, [], "package", { selection: null }, { selection: [] }]) {
      gatewayFetchMock.mockImplementation(async () => jsonResponse(payload));

      await expect(fetchWorkflowSelection("media")).rejects.toThrow(
        "Malformed workflow definition package:",
      );
    }
  });
});

describe("what a registered workflow declares", () => {
  test("returns the parameter schema, description and versions with the selection", async () => {
    const parameter_schema = {
      type: "object",
      required: ["bucket"],
      properties: { bucket: { type: "string" }, marker: { type: "string" } },
    };
    gatewayFetchMock.mockImplementation(async () => jsonResponse({
      workflow_name: "steplane_two_step_fixture",
      version: "1.0.0",
      versions: ["1.0.0", "0.9.0", 7],
      description: "Two-step fixture",
      parameter_schema,
      steps: [],
    }));

    expect(await fetchWorkflowPackage("steplane_two_step_fixture")).toEqual({
      selection: null,
      parameterSchema: parameter_schema,
      description: "Two-step fixture",
      version: "1.0.0",
      versions: ["1.0.0", "0.9.0"],
    });
    expect(gatewayFetchMock).toHaveBeenCalledWith("/gw/workflows/steplane_two_step_fixture/package");
  });

  test("a package without a schema declares none", async () => {
    expect(await fetchWorkflowPackage("media")).toEqual({
      selection: null, parameterSchema: null, description: "", version: "", versions: [],
    });
  });

  test("a refused request carries its status", async () => {
    gatewayFetchMock.mockImplementation(async () => jsonResponse({ detail: "missing" }, 404));

    await expect(fetchWorkflowPackage("Two-step fixture")).rejects.toMatchObject({ status: 404 });
  });
});
