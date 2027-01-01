import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AppEnv } from "../../src/env";
import type { AuthSession } from "../../src/types";
import { WorkflowWorkbenchPage } from "../../src/workflows/WorkflowWorkbenchPage";
import type { JsonRecord } from "../../src/workflows/types";
import { all, cleanup, click, mount, one, typeInto } from "../helpers";
import type { ExpectedCall } from "./fixtures";
import {
  BUCKET,
  bucketListBody,
  bucketListCall,
  commitBody,
  declaredOutputsBody,
  describeBody,
  describeCall,
  DIGEST,
  EXECUTION_ID,
  executionBody,
  FakeTransport,
  NAME,
  OUTPUT_BUCKET,
  planBody,
  PROJECT,
  PRINCIPAL,
  resultsBody,
  SHA,
  VERSION,
} from "./fixtures";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function session(fields: Partial<AuthSession> = {}): AuthSession {
  return {
    user: PRINCIPAL,
    email: "scientist@example.invalid",
    admin: false,
    project: PROJECT,
    memberships: [PROJECT],
    membershipMode: "local",
    expiresAt: null,
    local: true,
    ...fields,
  };
}

function env(): AppEnv {
  return {
    fetch: () => Promise.reject(new Error("The workbench must use its WorkflowTransport")),
    commandFetch: () => Promise.reject(new Error("Unexpected production fetch in typed-transport test")),
    eventSource: () => {
      throw new Error("Workflow SSE is not supported");
    },
    base: "/app/next/",
    pathname: () => "/app/next/workflows",
    push: () => undefined,
    onPopState: () => () => undefined,
    now: () => 0,
    setTitle: () => undefined,
    assign: () => undefined,
    open: () => false,
  };
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 12; index += 1) await Promise.resolve();
  });
}

function selectValue(root: ParentNode, selector: string, value: string): void {
  const element = one(root, selector) as HTMLSelectElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  act(() => {
    setter?.call(element, value);
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function mountWorkbench(transport: FakeTransport) {
  const mounted = mount(<WorkflowWorkbenchPage env={env()} session={session()} transport={transport} />);
  await settle();
  return mounted;
}

async function describeFixture(root: ParentNode): Promise<void> {
  typeInto(one(root, "#r4-workflow-ref") as HTMLInputElement, `${NAME}@${VERSION}`);
  click(one(root, ".r4-workflow-describe-button"));
  await settle();
}

async function describeAndDraft(root: ParentNode): Promise<void> {
  await describeFixture(root);
  selectValue(root, "#r4-workflow-bucket", BUCKET);
  typeInto(one(root, '[data-workflow-parameter="marker"]') as HTMLInputElement, "fixture");
}

function submittedPlan(parameters: JsonRecord): ExpectedCall {
  return {
    method: "POST",
    path: `/gw/workflows/${NAME}/plan`,
    body: { parameters, version: VERSION },
    payload: planBody({ signed: { parameters } }),
  };
}

function successfulStatus(): ExpectedCall {
  return {
    method: "GET",
    path: `/gw/workflows/executions/${EXECUTION_ID}`,
    payload: executionBody("succeeded", "succeeded"),
  };
}

function resultsCalls(): ExpectedCall[] {
  return [
    { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/manifest`, status: 404, code: "not_found" },
    { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/outputs`, payload: declaredOutputsBody() },
    { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/results`, payload: resultsBody() },
  ];
}

describe("WorkflowWorkbenchPage definition, plan and explicit commit", () => {
  it("describes an immutable definition, discovers owned pairs, and plans without creating a run", async () => {
    const parameters = { bucket: BUCKET, marker: "fixture", attempts: 2, enabled: false };
    const transport = new FakeTransport([
      describeCall(),
      bucketListCall(),
      bucketListCall(),
      submittedPlan(parameters),
    ]);
    const { container } = await mountWorkbench(transport);

    await describeAndDraft(container);
    expect(container.textContent).toContain(`${NAME}@${VERSION}`);
    expect(container.textContent).toContain(SHA);
    // Only bucket is required by this fixture's actual schema; the UI must not invent marker as required.
    expect(one(container, '[data-workflow-parameter="marker"]').getAttribute("aria-required")).toBe("false");
    expect(one(container, "#r4-workflow-output-bucket").textContent).toContain(OUTPUT_BUCKET);

    typeInto(
      one(container, "#r4-workflow-additional-parameters") as HTMLTextAreaElement,
      '{"attempts":2,"enabled":false}',
    );
    click(one(container, ".r4-workflow-plan-button"));
    await settle();

    expect(transport.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      `GET /gw/workflows/${NAME}`,
      "GET /gw/buckets",
      "GET /gw/buckets",
      `POST /gw/workflows/${NAME}/plan`,
    ]);
    expect(transport.jobMutationCalls).toEqual([]);
    expect(one(container, ".r4-workflow-plan-review").textContent).toContain(DIGEST);
    expect(one(container, ".r4-workflow-plan-parameters").textContent).toContain('"attempts": 2');
    expect(one(container, ".r4-workflow-plan-parameters").textContent).toContain('"enabled": false');
    expect(one(container, ".r4-workflow-plan-placement").textContent).toContain("podman-staged");
    expect(one(container, ".r4-workflow-plan-resources").textContent).toContain("7200");
    expect(one(container, ".r4-workflow-plan-binding").textContent).toContain(PRINCIPAL);
    expect(one(container, ".r4-workflow-plan-binding").textContent).toContain(PROJECT);
    // No input files were signed: said in a word, never as the wire value "null".
    expect(one(container, ".r4-workflow-plan-input-files").textContent).toBe("None");
    expect(all(container, ".r4-workflow-plan-steps tbody tr")).toHaveLength(3);
  });

  it("posts exactly the reviewed signed plan, then renders durable results and only checked outputs", async () => {
    const parameters = { bucket: BUCKET, marker: "fixture" };
    const committedPlan = planBody();
    const transport = new FakeTransport([
      describeCall(),
      bucketListCall(),
      bucketListCall(),
      submittedPlan(parameters),
      {
        method: "POST",
        path: `/gw/workflows/${NAME}/commit`,
        body: { signed: committedPlan.signed, digest: DIGEST, auto: false },
        payload: commitBody(),
      },
      successfulStatus(),
      ...resultsCalls(),
    ]);
    const { container } = await mountWorkbench(transport);
    await describeAndDraft(container);
    click(one(container, ".r4-workflow-plan-button"));
    await settle();
    click(one(container, ".r4-workflow-commit-button"));
    await settle();
    await vi.waitFor(() => {
      expect(one(container, ".r4-workflow-results").textContent).toContain("chained");
    });

    const commit = transport.calls.find((call) => call.path.endsWith("/commit"));
    expect(commit?.body).toEqual({ signed: committedPlan.signed, digest: DIGEST, auto: false });
    expect(commit?.body).not.toHaveProperty("parameters");
    expect(commit?.body).not.toHaveProperty("auto_commit");
    expect(one(container, ".r4-workflow-execution-status").textContent).toContain("succeeded");
    expect(one(container, ".r4-workflow-results").textContent).toContain("chained");

    const choices = all(container, ".r4-workflow-downloads button");
    expect(choices).toHaveLength(2);
    expect(choices.map((choice) => choice.textContent)).toEqual(["Verify produce", "Verify consume"]);
    expect(all(container, ".r4-workflow-downloads a")).toHaveLength(0);
    expect(all(container, ".r4-workflow-output-direct-download")).toHaveLength(0);
    expect(container.textContent).toContain("sha256: verified");
    expect(container.textContent).not.toContain("do-not-turn-this-arbitrary-string-into-a-download");
    expect(transport.calls.some((call) => call.path.includes("artifacts") || call.path.includes("/trigger"))).toBe(false);
    expect(transport.remaining).toBe(0);
  });

  it("renders actual schema types and preserves typed input_files in their exact order", async () => {
    const described = describeBody();
    described.parameter_schema = {
      type: "object",
      properties: {
        bucket: { type: "string" },
        count: { type: "integer" },
        ratio: { type: "number" },
        flag: { type: "boolean" },
        metadata: { type: "object" },
        labels: { type: "array" },
        mode: { type: ["string", "null"], default: "auto" },
      },
      required: ["bucket", "count", "flag"],
    };
    const parameters = {
      bucket: BUCKET,
      count: 2,
      ratio: 0.5,
      flag: true,
      metadata: { nested: [1, false, null] },
      labels: ["a", "b"],
      mode: "auto",
    };
    const inputFiles = ["raw/b.dat", "raw/a.dat"];
    const transport = new FakeTransport([
      { ...describeCall(), payload: described },
      bucketListCall(),
      bucketListCall(),
      {
        method: "POST",
        path: `/gw/workflows/${NAME}/plan`,
        body: { parameters, input_files: inputFiles, version: VERSION },
        payload: planBody({ signed: { parameters, input_files: inputFiles } }),
      },
    ]);
    const { container } = await mountWorkbench(transport);
    await describeFixture(container);
    selectValue(container, "#r4-workflow-bucket", BUCKET);
    expect(one(container, '[data-workflow-parameter="count"]').getAttribute("aria-required")).toBe("true");
    expect(one(container, '[data-workflow-parameter="flag"]').getAttribute("aria-required")).toBe("true");
    expect(one(container, '[data-workflow-parameter="ratio"]').getAttribute("aria-required")).toBe("false");
    typeInto(one(container, '[data-workflow-parameter="count"]') as HTMLInputElement, "2");
    typeInto(one(container, '[data-workflow-parameter="ratio"]') as HTMLInputElement, "0.5");
    selectValue(container, '[data-workflow-parameter="flag"]', "true");
    typeInto(one(container, '[data-workflow-parameter="metadata"]') as HTMLTextAreaElement, '{"nested":[1,false,null]}');
    typeInto(one(container, '[data-workflow-parameter="labels"]') as HTMLTextAreaElement, '["a","b"]');
    expect((one(container, '[data-workflow-parameter="mode"]') as HTMLTextAreaElement).value).toBe('"auto"');
    typeInto(one(container, "#r4-workflow-input-files") as HTMLTextAreaElement, '["raw/b.dat","raw/a.dat"]');
    click(one(container, ".r4-workflow-plan-button"));
    await settle();

    expect(transport.calls.at(-1)?.body).toEqual({ parameters, input_files: inputFiles, version: VERSION });
    expect(one(container, ".r4-workflow-plan-input-files").textContent).toContain('"raw/b.dat"');
    expect(one(container, ".r4-workflow-plan-input-files").textContent?.indexOf("raw/b.dat") ?? -1).toBeLessThan(
      one(container, ".r4-workflow-plan-input-files").textContent?.indexOf("raw/a.dat") ?? -1,
    );
    expect(transport.jobMutationCalls).toEqual([]);
  });

  it("validates additional JSON locally and never silently coerces it", async () => {
    const transport = new FakeTransport([describeCall(), bucketListCall()]);
    const { container } = await mountWorkbench(transport);
    await describeAndDraft(container);
    typeInto(one(container, "#r4-workflow-additional-parameters") as HTMLTextAreaElement, '{"attempts":"2"');
    click(one(container, ".r4-workflow-plan-button"));
    await settle();

    expect(one(container, '[role="alert"]').textContent).toContain("Additional parameters must be valid JSON");
    expect(transport.calls).toHaveLength(2);
    expect(transport.jobMutationCalls).toEqual([]);
  });

  it("preserves an owner refusal code and exact untruncated detail and stops before execution", async () => {
    const detail = `Denied without truncation: ${"exact-owner-detail-".repeat(30)}`;
    const transport = new FakeTransport([
      describeCall(),
      bucketListCall(),
      bucketListCall(),
      {
        method: "POST",
        path: `/gw/workflows/${NAME}/plan`,
        body: { parameters: { bucket: BUCKET, marker: "fixture" }, version: VERSION },
        status: 403,
        code: "workflows.fixture_denied",
        rawBody: JSON.stringify({ detail }),
      },
    ]);
    const { container } = await mountWorkbench(transport);
    await describeAndDraft(container);
    click(one(container, ".r4-workflow-plan-button"));
    await settle();

    const alert = one(container, '[role="alert"]');
    expect(alert.textContent).toContain("workflows.fixture_denied");
    expect(alert.textContent).toContain("403");
    expect(alert.textContent).toContain(detail);
    expect(document.activeElement).toBe(alert);
    expect(transport.jobMutationCalls).toEqual([]);
    expect(transport.calls.some((call) => call.path.includes("/executions/"))).toBe(false);
  });

  it("degrades user_account without a grant to terminal signing guidance instead of Commit", async () => {
    const parameters = { bucket: BUCKET, marker: "fixture" };
    const transport = new FakeTransport([
      describeCall(),
      bucketListCall(),
      bucketListCall(),
      {
        ...submittedPlan(parameters),
        payload: planBody({ lane: "slurm-remote", requires_intent: true, grant_id: null, signed: { parameters } }),
      },
    ]);
    const { container } = await mountWorkbench(transport);
    await describeAndDraft(container);
    click(one(container, ".r4-workflow-plan-button"));
    await settle();

    const capability = one(container, ".r4-workflow-capability");
    expect(capability.textContent).toContain("requires_signed_intent");
    expect(capability.textContent).toContain("R4 terminal");
    expect(capability.textContent).toContain("use_r4_terminal_for_signing");
    expect(capability.textContent).toContain("not claimed");
    expect(all(container, ".r4-workflow-commit-button")).toHaveLength(0);
    expect(transport.jobMutationCalls).toEqual([]);
    expect(container.textContent).not.toContain("Fugaku ready");
  });

  it("creates only a caller-owned personal bucket and selects its mandatory output pair", async () => {
    const created = (bucketListBody().buckets as JsonRecord[])[0]!;
    const transport = new FakeTransport([
      describeCall(),
      bucketListCall({ buckets: [] }),
      { method: "POST", path: "/gw/buckets", body: { project: PROJECT, alias: "fixture" }, status: 201, payload: created },
    ]);
    const { container } = await mountWorkbench(transport);
    await describeFixture(container);
    typeInto(one(container, "#r4-workflow-bucket-alias") as HTMLInputElement, " fixture ");
    click(one(container, ".r4-workflow-create-bucket-button"));
    await settle();

    expect(transport.calls.at(-1)?.body).toEqual({ project: PROJECT, alias: "fixture" });
    expect((one(container, "#r4-workflow-bucket") as HTMLSelectElement).value).toBe(BUCKET);
    expect(one(container, "#r4-workflow-output-bucket").textContent).toContain(OUTPUT_BUCKET);
    expect(transport.jobMutationCalls).toEqual([]);
  });
});
