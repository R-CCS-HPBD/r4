import { describe, expect, it, vi } from "vitest";

import { createWorkflowClient } from "../../src/workflows/client";
import { outputDownloadReferences } from "../../src/workflows/downloads";
import { parseDeclaredOutputs } from "../../src/workflows/parse";
import { projectPlan } from "../../src/workflows/projection";
import type { JsonRecord, WorkflowTransport, WorkflowTransportRequest } from "../../src/workflows/types";
import {
  BUCKET,
  bucketListBody,
  bucketListCall,
  commitCall,
  declaredOutputsBody,
  definitionFixture,
  DIGEST,
  EXECUTION_ID,
  executionBody,
  FakeTransport,
  GRANT_ID,
  OUTPUT_BUCKET,
  planBody,
  planCall,
  planFixture,
  PROJECT,
  PRINCIPAL,
  VERSION,
} from "./fixtures";
import type { ExpectedCall } from "./fixtures";

function client(transport: WorkflowTransport) {
  return createWorkflowClient({ transport, projectId: PROJECT, principal: PRINCIPAL });
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ name: "WorkflowClientError", code });
}

function submittedPlanCall(
  body: JsonRecord,
  parameters: JsonRecord,
  inputFiles?: readonly string[],
): ExpectedCall {
  return {
    ...planCall(body),
    body: {
      parameters,
      version: VERSION,
      ...(inputFiles === undefined ? {} : { input_files: [...inputFiles] }),
    },
  };
}

async function planFromResponse(
  body: JsonRecord,
  parameters: JsonRecord = { bucket: BUCKET, marker: "fixture" },
  inputFiles?: readonly string[],
) {
  const transport = new FakeTransport([bucketListCall(), submittedPlanCall(body, parameters, inputFiles)]);
  const plan = await client(transport).plan(definitionFixture(), { parameters, inputFiles });
  expect(transport.remaining).toBe(0);
  return plan;
}

async function settleWithin(promise: Promise<unknown>, milliseconds = 40): Promise<unknown> {
  return Promise.race([
    promise.then(
      (value) => value,
      (error: unknown) => error,
    ),
    new Promise<"still-pending">((resolve) => setTimeout(() => resolve("still-pending"), milliseconds)),
  ]);
}

describe("grant-backed recommit degradation", () => {
  it("commits one covering grant once, then refuses recommit locally without changing the signed plan", async () => {
    const plan = planFixture({ requires_intent: true, grant_id: GRANT_ID, lane: "slurm-remote" });
    const expected = commitCall(false, { grant_id: GRANT_ID, run_spec_id: "f".repeat(64) });
    expected.body = { signed: plan.signed, digest: DIGEST, auto: false };
    const transport = new FakeTransport([expected]);
    const workflows = client(transport);
    const before = JSON.stringify(plan.signed);

    await expect(workflows.commit(plan)).resolves.toMatchObject({ grantId: GRANT_ID });
    await expect(workflows.recommit(plan)).rejects.toMatchObject({
      name: "WorkflowClientError",
      code: "grant_recommit_unsupported",
      action: "use_existing_execution_or_plan_again",
    });
    expect(transport.calls).toHaveLength(1);
    expect(transport.jobMutationCalls).toHaveLength(1);
    expect(JSON.stringify(plan.signed)).toBe(before);
  });
});

describe("exact signed-request binding and confirmation", () => {
  it("exposes every signed input and preserves JSON object-key ordering without weakening array order", async () => {
    const parameters = {
      bucket: BUCKET,
      marker: "fixture",
      nested: { z: 1, a: [{ left: "L", right: "R" }] },
      mode: "gpu",
    };
    const inputFiles = ["raw/b.dat", "raw/a.dat"];
    const body = planBody({
      signed: {
        parameters: {
          mode: "gpu",
          nested: { a: [{ right: "R", left: "L" }], z: 1 },
          marker: "fixture",
          bucket: BUCKET,
        },
        input_files: inputFiles,
      },
    });

    const plan = await planFromResponse(body, parameters, inputFiles);
    expect(projectPlan(plan)).toMatchObject({
      projectId: PROJECT,
      userId: PRINCIPAL,
      parameters,
      inputFiles,
      lane: "podman-staged",
      partition: null,
      account: null,
      gpuSteps: 0,
      maxWallSeconds: 7200,
      maxGpuHours: 0,
      steps: [
        { name: "review", gpu: false, gpus: 0, attemptSeconds: 0, attempts: 1, maxWallSeconds: 0 },
        { name: "produce", gpu: false, gpus: 0, attemptSeconds: 3600, attempts: 1, maxWallSeconds: 3600 },
        { name: "consume", gpu: false, gpus: 0, attemptSeconds: 3600, attempts: 1, maxWallSeconds: 3600 },
      ],
    });
  });

  it("rejects added, removed, retyped and reordered signed parameters or input files", async () => {
    const parameters = { bucket: BUCKET, marker: "fixture", nested: { values: [1, 2] } };
    const inputFiles = ["raw/a.dat", "raw/b.dat"];
    const variants = [
      { parameters: { ...parameters, added: true }, inputFiles },
      { parameters: { bucket: BUCKET, nested: parameters.nested }, inputFiles },
      { parameters: { ...parameters, marker: 7 }, inputFiles },
      { parameters: { ...parameters, nested: { values: [2, 1] } }, inputFiles },
      { parameters, inputFiles: [...inputFiles].reverse() },
      { parameters, inputFiles: null },
    ];

    for (const variant of variants) {
      const body = planBody({
        signed: { parameters: variant.parameters, input_files: variant.inputFiles },
      });
      await expectCode(planFromResponse(body, parameters, inputFiles), "plan_binding_mismatch");
    }
  });

  it("requires every duplicated signed placement field to agree with its response projection", async () => {
    const variants = [
      ["lane", "slurm"],
      ["partition", "gpu"],
      ["account", "other-account"],
      ["gpu_steps", 2],
      ["max_wall_seconds", 60],
      ["max_gpu_hours", 3],
      ["expires_at", "2026-11-28T13:00:00+00:00"],
    ] as const;

    for (const [field, value] of variants) {
      const changed = planBody();
      (changed.signed as JsonRecord)[field] = value;
      await expectCode(planFromResponse(changed), "plan_binding_mismatch");
      const removed = planBody();
      delete removed[field];
      await expectCode(planFromResponse(removed), "plan_binding_mismatch");
    }
  });

  it("fails closed for additional signed execution fields instead of posting an incomplete review", async () => {
    const body = planBody({ signed: { cpu_limit: 8, execution_target: { nodes: 2 } } });
    await expectCode(planFromResponse(body), "plan_binding_mismatch");
  });

  it("rechecks the full parameter and input-file binding on commit and recommit", async () => {
    for (const method of ["commit", "recommit"] as const) {
      const plan = planFixture();
      plan.signed = { ...plan.signed, parameters: { bucket: BUCKET, marker: "tampered" } };
      const transport = new FakeTransport();
      await expectCode(client(transport)[method](plan), "plan_binding_mismatch");
      expect(transport.calls).toEqual([]);
    }
  });
});

describe("authenticated project binding rather than bucket labels", () => {
  it("keeps a caller-owned personal bucket with a different free experiment label usable", async () => {
    const buckets = bucketListBody();
    (buckets.buckets as JsonRecord[])[0]!.project = "free-experiment-label";
    const transport = new FakeTransport([bucketListCall(buckets), planCall()]);

    await expect(
      client(transport).plan(definitionFixture(), { parameters: { bucket: BUCKET, marker: "fixture" } }),
    ).resolves.toMatchObject({ projectId: PROJECT, bucket: BUCKET });
    expect(transport.calls[0]?.headers["X-Project-ID"]).toBe(PROJECT);
  });

  it("emits download references with only the verified bucket and key, never project selection", () => {
    const declared = parseDeclaredOutputs(declaredOutputsBody(), EXECUTION_ID);
    const refs = outputDownloadReferences(declared, { executionId: EXECUTION_ID, outputBucket: OUTPUT_BUCKET });

    expect(refs.map((ref) => ref.url)).toEqual([
      `/gw/files/download/runs/${EXECUTION_ID}/produce/produced.txt?bucket=${encodeURIComponent(OUTPUT_BUCKET)}`,
      `/gw/files/download/runs/${EXECUTION_ID}/consume/consumed.json?bucket=${encodeURIComponent(OUTPUT_BUCKET)}`,
    ]);
    expect(refs.every((ref) => "project_id" in ref.query)).toBe(false);
  });

  it("fails closed before outputs or commit for a stale plan from another client project", async () => {
    const plan = planFixture();
    const stale = { ...plan, projectId: "other-project", signed: { ...plan.signed, project_id: "other-project" } };
    for (const method of ["commit", "downloadReferences"] as const) {
      const transport = new FakeTransport();
      const pending = method === "commit"
        ? client(transport).commit(stale)
        : client(transport).downloadReferences(EXECUTION_ID, stale);
      await expectCode(pending, "project_binding_mismatch");
      expect(transport.calls).toEqual([]);
    }
  });
});

describe("cooperative cancellation and explicit request deadlines", () => {
  it("aborts a hanging status request, rejects immediately, and forwards the caller signal", async () => {
    const seen: WorkflowTransportRequest[] = [];
    const transport: WorkflowTransport = {
      request: (request) => {
        seen.push(request);
        return new Promise(() => {});
      },
    };
    const controller = new AbortController();
    const pending = client(transport).status(EXECUTION_ID, { signal: controller.signal });
    controller.abort();

    expect(await settleWithin(pending)).toMatchObject({ name: "AbortError" });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.signal).toBe(controller.signal);
  });

  it("races an abortable lifecycle sleep without another status read or onUpdate", async () => {
    const transport = new FakeTransport([
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}`, payload: executionBody("running") },
    ]);
    const controller = new AbortController();
    const updates: unknown[] = [];
    let forwardedSignal: AbortSignal | undefined;
    let notifySleep!: () => void;
    const sleeping = new Promise<void>((resolve) => { notifySleep = resolve; });
    const pending = client(transport).poll(EXECUTION_ID, {
      maxPolls: 3,
      signal: controller.signal,
      sleep: (_milliseconds, signal) => {
        forwardedSignal = signal;
        notifySleep();
        return new Promise<void>(() => {});
      },
      onUpdate: (execution) => updates.push(execution),
    });
    await sleeping;
    controller.abort();

    expect(await settleWithin(pending)).toMatchObject({ name: "AbortError" });
    expect(updates).toHaveLength(1);
    expect(transport.calls).toHaveLength(1);
    expect(forwardedSignal).toBe(controller.signal);
  });

  it("clears the default fake-timer sleep on abort and emits no later update", async () => {
    vi.useFakeTimers();
    try {
      const transport = new FakeTransport([
        { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}`, payload: executionBody("running") },
      ]);
      const controller = new AbortController();
      const updates: unknown[] = [];
      let notifyUpdate!: () => void;
      const updated = new Promise<void>((resolve) => { notifyUpdate = resolve; });
      const pending = client(transport).poll(EXECUTION_ID, {
        maxPolls: 3,
        intervalMs: 60_000,
        signal: controller.signal,
        onUpdate: (execution) => {
          updates.push(execution);
          notifyUpdate();
        },
      });
      await updated;
      await Promise.resolve();
      expect(vi.getTimerCount()).toBe(1);

      const settled = pending.then(
        (value) => value,
        (error: unknown) => error,
      );
      controller.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(await settled).toMatchObject({ name: "AbortError" });
      expect(vi.getTimerCount()).toBe(0);
      expect(updates).toHaveLength(1);
      expect(transport.calls).toHaveLength(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("applies an explicit per-request wall timeout inside poll without changing poll-count semantics", async () => {
    const seen: WorkflowTransportRequest[] = [];
    const transport: WorkflowTransport = {
      request: (request) => {
        seen.push(request);
        return new Promise(() => {});
      },
    };
    const pending = client(transport).poll(EXECUTION_ID, { maxPolls: 1, requestTimeoutMs: 5 });

    expect(await settleWithin(pending)).toMatchObject({ name: "WorkflowClientError", code: "request_timeout" });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.signal?.aborted).toBe(true);
  });
});
