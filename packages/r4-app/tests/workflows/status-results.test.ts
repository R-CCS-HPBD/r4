import { describe, expect, it } from "vitest";

import { createWorkflowClient } from "../../src/workflows/client";
import { outputDownloadReferences } from "../../src/workflows/downloads";
import { parseDeclaredOutputs } from "../../src/workflows/parse";
import { projectExecution, projectResults } from "../../src/workflows/projection";
import { WorkflowOwnerRefusal, WorkflowPollLimit } from "../../src/workflows/types";
import type { JsonRecord } from "../../src/workflows/types";
import type { ExpectedCall } from "./fixtures";
import {
  BUCKET,
  declaredOutputsBody,
  EXECUTION_ID,
  executionBody,
  FakeTransport,
  JOB_ID,
  OUTPUT_BUCKET,
  planFixture,
  PROJECT,
  PRINCIPAL,
  resultsBody,
} from "./fixtures";

function client(transport: FakeTransport) {
  return createWorkflowClient({ transport, projectId: PROJECT, principal: PRINCIPAL });
}

function statusCall(payload: unknown, status = 200, code?: string): ExpectedCall {
  return { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}`, status, code, payload };
}

function approvedExecution() {
  const body = executionBody("running", "succeeded");
  const execution = (body.execution as Record<string, unknown>);
  execution.gates = {
    review: { approved: true, approver: PRINCIPAL, comment: "bounded synthetic fixture" },
  };
  return body;
}

describe("durable status polling and the manual review route", () => {
  it("stops at review/waiting_approval, records the owner decision and preserves a second-decision 409", async () => {
    const detail = `Step 'review' in execution '${EXECUTION_ID}' already has a recorded gate decision`;
    const decisionPath = `/gw/workflows/executions/${EXECUTION_ID}/steps/review/approve`;
    const transport = new FakeTransport([
      statusCall(executionBody("running", "running")),
      statusCall(executionBody("running", "waiting_approval")),
      {
        method: "POST",
        path: decisionPath,
        body: { approved: true, comment: "bounded synthetic fixture" },
        payload: approvedExecution(),
      },
      {
        method: "POST",
        path: decisionPath,
        body: { approved: false, comment: "must not replace the first" },
        status: 409,
        code: "workflows.conflict",
        rawBody: JSON.stringify({ detail }),
      },
      statusCall(approvedExecution()),
      statusCall(executionBody("succeeded", "succeeded")),
    ]);
    const workflows = client(transport);
    const sleeps: number[] = [];

    const waiting = await workflows.poll(EXECUTION_ID, {
      maxPolls: 3,
      intervalMs: 25,
      sleep: async (ms) => void sleeps.push(ms),
      stopOnReviewGate: "review",
    });
    expect(waiting).toMatchObject({ executionId: EXECUTION_ID, durableJobId: JOB_ID, status: "running" });
    expect(sleeps).toEqual([25]);
    expect(projectExecution(waiting).reviewGate).toEqual({ state: "waiting", step: "review", canDecide: true });

    const approved = await workflows.decideGate(EXECUTION_ID, "review", {
      approved: true,
      comment: "bounded synthetic fixture",
    });
    expect(projectExecution(approved).reviewGate).toEqual({
      state: "approved",
      step: "review",
      canDecide: false,
      approver: PRINCIPAL,
      comment: "bounded synthetic fixture",
    });
    expect(transport.calls[2]?.body).not.toHaveProperty("approver");

    const conflict = workflows.decideGate(EXECUTION_ID, "review", {
      approved: false,
      comment: "must not replace the first",
    });
    await expect(conflict).rejects.toBeInstanceOf(WorkflowOwnerRefusal);
    await expect(conflict).rejects.toMatchObject({ status: 409, code: "workflows.conflict", message: detail, detail });

    const finished = await workflows.poll(EXECUTION_ID, { maxPolls: 2, intervalMs: 0 });
    expect(finished.status).toBe("succeeded");
    expect(projectExecution(finished).statusIsTerminal).toBe(true);
    expect(transport.remaining).toBe(0);
  });

  it("enforces the polling bound and returns no fabricated terminal state", async () => {
    const transport = new FakeTransport([statusCall(executionBody("running", "running"))]);
    const promise = client(transport).poll(EXECUTION_ID, { maxPolls: 1, intervalMs: 0 });
    await expect(promise).rejects.toBeInstanceOf(WorkflowPollLimit);
    await expect(promise).rejects.toMatchObject({
      code: "poll_limit",
      lastExecution: { executionId: EXECUTION_ID, status: "running" },
    });
    expect(transport.calls).toHaveLength(1);
  });
});

describe("results → declared outputs → checked owner download references", () => {
  it("reads native result manifests alongside legacy results", async () => {
    const manifest = {
      schema_version: 1,
      execution_id: EXECUTION_ID,
      status: "succeeded",
      outputs: [{ bucket: OUTPUT_BUCKET, key: `runs/${EXECUTION_ID}/produce/produced.txt` }],
    };
    const nativeTransport = new FakeTransport([
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/manifest`, payload: manifest },
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/results`, payload: resultsBody() },
    ]);
    const native = await client(nativeTransport).results(EXECUTION_ID);

    expect(native.manifest).toEqual(manifest);
    expect(native.durableJobId).toBe(JOB_ID);
    expect(Object.keys(native.steps)).toEqual(["produce", "consume"]);
    expect(nativeTransport.remaining).toBe(0);

    const stringVersionTransport = new FakeTransport([
      {
        method: "GET",
        path: `/gw/workflows/executions/${EXECUTION_ID}/manifest`,
        payload: { ...manifest, schema_version: "1.0" },
      },
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/results`, payload: resultsBody() },
    ]);
    const stringVersion = await client(stringVersionTransport).results(EXECUTION_ID);
    expect(stringVersion.manifest?.schema_version).toBe("1.0");

    const legacyTransport = new FakeTransport([
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/manifest`, status: 404, code: "not_found" },
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/results`, payload: resultsBody() },
    ]);
    const legacy = await client(legacyTransport).results(EXECUTION_ID);

    expect(legacy.manifest).toBeNull();
    expect(legacy.durableJobId).toBe(JOB_ID);
    expect(legacyTransport.remaining).toBe(0);
  });

  it("rejects unsupported or mismatched native manifests without hiding the failure", async () => {
    for (const manifest of [
      { schema_version: 2, execution_id: EXECUTION_ID },
      { schema_version: 1, execution_id: "wf-other-execution" },
    ]) {
      const transport = new FakeTransport([
        { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/manifest`, payload: manifest },
      ]);
      await expect(client(transport).results(EXECUTION_ID)).rejects.toMatchObject({
        name: "WorkflowClientError",
        code: "invalid_owner_response",
      });
      expect(transport.remaining).toBe(0);
    }
  });

  it("surfaces a non-404 manifest refusal without reading legacy results", async () => {
    const transport = new FakeTransport([
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/manifest`, status: 401, code: "auth.required" },
    ]);
    await expect(client(transport).results(EXECUTION_ID)).rejects.toMatchObject({
      name: "WorkflowOwnerRefusal",
      status: 401,
      code: "auth.required",
    });
    expect(transport.remaining).toBe(0);
  });

  it("uses only the owner /outputs bucket+key and its verified step_output provenance", async () => {
    const transport = new FakeTransport([
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/manifest`, status: 404, code: "not_found" },
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/results`, payload: resultsBody() },
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/outputs`, payload: declaredOutputsBody() },
    ]);
    const workflows = client(transport);
    const results = await workflows.results(EXECUTION_ID);
    const declared = await workflows.declaredOutputs(EXECUTION_ID);
    const refs = outputDownloadReferences(declared, { executionId: EXECUTION_ID, outputBucket: OUTPUT_BUCKET });

    expect(refs.map((ref) => ref.url)).toEqual([
      `/gw/files/download/runs/${EXECUTION_ID}/produce/produced.txt?bucket=${encodeURIComponent(OUTPUT_BUCKET)}`,
      `/gw/files/download/runs/${EXECUTION_ID}/consume/consumed.json?bucket=${encodeURIComponent(OUTPUT_BUCKET)}`,
    ]);
    expect(refs.every((ref) => ref.bucket === OUTPUT_BUCKET && ref.query.bucket === OUTPUT_BUCKET)).toBe(true);
    expect(refs.every((ref) => !("project_id" in ref.query))).toBe(true);
    expect(refs.every((ref) => ref.path.startsWith(`/gw/files/download/runs/${EXECUTION_ID}/`))).toBe(true);
    expect(JSON.stringify(refs)).not.toContain("do-not-turn-this-arbitrary-string-into-a-download");
    expect(results.durableJobId).toBe(JOB_ID);
    expect(projectResults(results, declared, refs)).toMatchObject({
      executionId: EXECUTION_ID,
      executionStatus: "succeeded",
      downloads: refs,
    });
  });

  it("can obtain the same checked references through the bounded client", async () => {
    const transport = new FakeTransport([
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/outputs`, payload: declaredOutputsBody() },
    ]);
    const refs = await client(transport).downloadReferences(EXECUTION_ID, planFixture());
    expect(refs).toHaveLength(2);
    expect(new Set(refs.map((ref) => ref.bucket))).toEqual(new Set([OUTPUT_BUCKET]));
    expect(BUCKET).not.toBe(OUTPUT_BUCKET);
  });

  it("preserves server playback candidates in declared outputs", () => {
    const body = declaredOutputsBody();
    const candidates = [
      { bucket: OUTPUT_BUCKET, key: `runs/${EXECUTION_ID}/produce/preview.mp4`, kind: "video" },
      { bucket: null, key: null, kind: null },
    ];
    (body.outputs as JsonRecord[])[0]!.playback_candidates = candidates;

    const declared = parseDeclaredOutputs(body, EXECUTION_ID);

    expect(declared.outputs[0]?.playbackCandidates).toEqual(candidates);
    expect(declared.outputs[1]?.playbackCandidates).toEqual([]);
  });

  it("refuses the entire download set if any row leaves the selected -output pair", async () => {
    const body = declaredOutputsBody();
    const outputs = body.outputs as Record<string, unknown>[];
    outputs[1]!.bucket = "wf-runner-output";
    (outputs[1]!.provenance as Record<string, unknown>).bucket = "wf-runner-output";
    const parsed = await outputsFromTransport(body);
    expectDownloadRefusal(parsed);
  });

  it("does not expose an arbitrary or unverified reference even when /results mentions one", async () => {
    const body = declaredOutputsBody();
    const outputs = body.outputs as Record<string, unknown>[];
    outputs[0]!.provenance = null;
    const parsed = await outputsFromTransport(body);
    expectDownloadRefusal(parsed);

    const running = declaredOutputsBody();
    running.execution_status = "running";
    const partial = await outputsFromTransport(running);
    expect(() => outputDownloadReferences(partial, { executionId: EXECUTION_ID, outputBucket: OUTPUT_BUCKET })).toThrowError(
      /owner status is running/,
    );
  });
});

function expectDownloadRefusal(declared: Awaited<ReturnType<typeof outputsFromTransport>>): void {
  try {
    outputDownloadReferences(declared, { executionId: EXECUTION_ID, outputBucket: OUTPUT_BUCKET });
    expect.unreachable("unsafe output must not produce a download");
  } catch (error) {
    expect(error).toMatchObject({ name: "WorkflowClientError", code: "download_policy_refused" });
  }
}

async function outputsFromTransport(payload: unknown) {
  const transport = new FakeTransport([
    { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/outputs`, payload },
  ]);
  return client(transport).declaredOutputs(EXECUTION_ID);
}
