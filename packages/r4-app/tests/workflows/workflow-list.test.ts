/**
 * The list of workflows the user may run (UX review 2026-12-30,
 * web-next-persona-01): the client reads the route the edge already serves
 * (GET /gw/workflows) and keeps only rows a run can be started from.
 */

import { describe, expect, it } from "vitest";

import { createWorkflowClient } from "../../src/workflows/client";
import { parseWorkflowList } from "../../src/workflows/parse";
import { WorkflowClientError, WorkflowOwnerRefusal } from "../../src/workflows/types";
import { FakeTransport, LIST_PATH, NAME, PRINCIPAL, PROJECT, VERSION, workflowListBody } from "./fixtures";

function client(transport: FakeTransport) {
  return createWorkflowClient({ transport, projectId: PROJECT, principal: PRINCIPAL });
}

describe("workflow list", () => {
  it("reads GET /gw/workflows with the project header and returns name, default version and versions", async () => {
    const transport = new FakeTransport([], [
      {
        payload: workflowListBody([
          { name: "zeta", version: "2.0.0", versions: ["2.0.0", "1.0.0"], description: "Second", user_id: "other", shared: true },
          { name: NAME, version: VERSION, versions: [VERSION], description: "First", scope: "user", user_id: PRINCIPAL },
        ]),
      },
    ]);
    const rows = await client(transport).listWorkflows();

    expect(transport.listCalls).toHaveLength(1);
    expect(transport.listCalls[0]?.method).toBe("GET");
    expect(transport.listCalls[0]?.path).toBe(LIST_PATH);
    expect(transport.listCalls[0]?.headers["X-Project-ID"]).toBe(PROJECT);
    expect(transport.calls).toHaveLength(0);
    expect(rows).toEqual([
      { name: NAME, version: VERSION, versions: [VERSION], description: "First", shared: false },
      { name: "zeta", version: "2.0.0", versions: ["2.0.0", "1.0.0"], description: "Second", shared: true },
    ]);
  });

  it("keeps one row per name and drops rows no run can be started from", () => {
    const rows = parseWorkflowList({
      workflows: [
        { name: "fit", version: "1.2.0", versions: ["1.2.0", "1.0.0"] },
        { name: "fit", version: "0.9.0", versions: ["0.9.0"], user_id: "someone-else", shared: true },
        { name: "no-version" },
        { name: "bad-version", version: "latest" },
        { version: "1.0.0" },
        "not a row",
        { name: "only-versions", versions: ["3.0.0"] },
      ],
    });
    expect(rows.map((row) => `${row.name}@${row.version}`)).toEqual(["fit@1.2.0", "only-versions@3.0.0"]);
    expect(rows[0]?.versions).toEqual(["1.2.0", "1.0.0"]);
    expect(rows[1]?.description).toBe("");
  });

  it("refuses an answer without a workflows array instead of showing it as an empty list", () => {
    expect(() => parseWorkflowList({ status: "ok" })).toThrowError(WorkflowClientError);
    expect(() => parseWorkflowList([])).toThrowError(WorkflowClientError);
  });

  it("reports a missing route as a refusal, never as an empty list", async () => {
    const transport = new FakeTransport([], [{ status: 404, rawBody: "<html><body>404 Not Found</body></html>" }]);
    await expect(client(transport).listWorkflows()).rejects.toBeInstanceOf(WorkflowOwnerRefusal);
  });
});
