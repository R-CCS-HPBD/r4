import { describe, expect, it } from "vitest";

import { createWorkflowClient } from "../../src/workflows/client";
import { commitCapability, workflowActionSupport } from "../../src/workflows/capability";
import { USER_HPC_BROWSER_CAPABILITY, WorkflowClientError, WorkflowOwnerRefusal } from "../../src/workflows/types";
import {
  BUCKET,
  bucketListBody,
  bucketListCall,
  commitCall,
  definitionFixture,
  describeCall,
  DIGEST,
  EXECUTION_ID,
  FakeTransport,
  GRANT_ID,
  JOB_ID,
  NAME,
  planBody,
  planCall,
  planFixture,
  PROJECT,
  PRINCIPAL,
  VERSION,
} from "./fixtures";

function client(transport: FakeTransport) {
  return createWorkflowClient({ transport, projectId: PROJECT, principal: PRINCIPAL });
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ name: "WorkflowClientError", code });
}

describe("immutable describe → caller-owned plan → explicit idempotent commit", () => {
  it("pins name@version, signs params.bucket and recommits only the same plan", async () => {
    const transport = new FakeTransport([
      describeCall(),
      bucketListCall(),
      planCall(),
      commitCall(false),
      commitCall(true),
    ]);
    const workflows = client(transport);

    const definition = await workflows.describe(`${NAME}@${VERSION}`);
    const plan = await workflows.plan(definition, { parameters: { bucket: BUCKET, marker: "fixture" } });
    expect(plan).toMatchObject({
      ref: { name: NAME, version: VERSION },
      sourceSha256: definition.sourceSha256,
      bucket: BUCKET,
      outputBucket: `${BUCKET}-output`,
      requiresIntent: false,
      grantId: null,
    });
    expect(plan).not.toHaveProperty("executionId");
    expect(plan.signed.parameters).toEqual({ bucket: BUCKET, marker: "fixture" });

    const first = await workflows.commit(plan);
    const second = await workflows.recommit(plan);
    expect(first).toMatchObject({ executionId: EXECUTION_ID, durableJobId: JOB_ID, planId: plan.planId });
    expect(second).toMatchObject({ executionId: EXECUTION_ID, durableJobId: JOB_ID, planId: plan.planId, existingRun: true });
    expect(transport.calls.filter((call) => call.path.endsWith("/commit"))).toHaveLength(2);
    expect(transport.calls.some((call) => call.path.includes("/trigger"))).toBe(false);
    expect(transport.remaining).toBe(0);
  });

  it("creates and validates the same personal input/-output pair used by the local receipt", async () => {
    const row = (bucketListBody().buckets as Record<string, unknown>[])[0]!;
    const transport = new FakeTransport([
      { method: "POST", path: "/gw/buckets", body: { project: PROJECT, alias: "fixture" }, status: 201, payload: row },
    ]);
    await expect(client(transport).createBucket(" fixture ")).resolves.toMatchObject({
      bucket: BUCKET,
      outputBucket: `${BUCKET}-output`,
      owner: PRINCIPAL,
      kind: "personal",
    });
    expect(transport.remaining).toBe(0);
  });

  it("requires a caller-owned bucket before any fresh-run plan request", async () => {
    const transport = new FakeTransport();
    await expectCode(client(transport).plan(definitionFixture()), "output_bucket_required");
    await expectCode(
      client(transport).plan(definitionFixture(), { parameters: { bucket: "  " } }),
      "output_bucket_required",
    );
    expect(transport.calls).toEqual([]);
  });

  it("does not treat a shared or malformed pair as the caller-owned output destination", async () => {
    const shared = new FakeTransport([bucketListCall(bucketListBody("shared"))]);
    await expectCode(client(shared).plan(definitionFixture(), { parameters: { bucket: BUCKET } }), "bucket_not_owned");
    expect(shared.calls.map((call) => call.path)).toEqual(["/gw/buckets"]);

    const malformedBody = bucketListBody();
    (malformedBody.buckets as Record<string, unknown>[])[0]!.output_bucket = "wf-runner-output";
    const malformed = new FakeTransport([bucketListCall(malformedBody)]);
    await expectCode(client(malformed).plan(definitionFixture(), { parameters: { bucket: BUCKET } }), "invalid_owner_response");
    expect(malformed.calls.map((call) => call.path)).toEqual(["/gw/buckets"]);
  });

  it("fails closed when the signed plan changes the selected bucket or immutable pin", async () => {
    const badBucket = planBody({ signed: { parameters: { bucket: "somebody-else.default.input" } } });
    const transport = new FakeTransport([bucketListCall(), planCall(badBucket)]);
    await expectCode(
      client(transport).plan(definitionFixture(), { parameters: { bucket: BUCKET, marker: "fixture" } }),
      "plan_binding_mismatch",
    );
    expect(transport.jobMutationCalls).toEqual([]);
  });
});

describe("ADR-112 capability boundary", () => {
  it("degrades user_account without one covering grant to terminal signing, with no commit/job call", async () => {
    const plan = planFixture({ requires_intent: true, grant_id: null, lane: "slurm-remote" });
    expect(commitCapability(plan)).toMatchObject({
      kind: "degraded",
      code: "requires_signed_intent",
      action: "use_r4_terminal_for_signing",
      userAccount: true,
      productionUserHpcAcceptance: "not_claimed",
    });

    const transport = new FakeTransport();
    await expect(client(transport).commit(plan)).rejects.toMatchObject({
      name: "WorkflowClientError",
      code: "requires_signed_intent",
      action: "use_r4_terminal_for_signing",
    });
    expect(transport.jobMutationCalls).toEqual([]);
    expect(transport.calls).toEqual([]);
  });

  it("uses only the existing owner admission for a plan with one bounded grant", async () => {
    const plan = planFixture({ requires_intent: true, grant_id: GRANT_ID, lane: "slurm-remote" });
    expect(commitCapability(plan)).toMatchObject({ kind: "commit", code: "bounded_grant_commit", grantId: GRANT_ID });
    const expected = commitCall(false, { grant_id: GRANT_ID, run_spec_id: "f".repeat(64) });
    expected.body = { signed: plan.signed, digest: DIGEST, auto: false };
    const transport = new FakeTransport([expected]);

    const committed = await client(transport).commit(plan);
    expect(committed).toMatchObject({ grantId: GRANT_ID, runSpecId: "f".repeat(64) });
    expect(transport.calls[0]?.body).toEqual({ signed: plan.signed, digest: DIGEST, auto: false });
    expect(transport.calls[0]?.body).not.toHaveProperty("intent");
    expect(transport.calls[0]?.body).not.toHaveProperty("signature");
  });

  it("fails closed for an ungated local uploaded-step lane", async () => {
    const plan = planFixture({ lane: "inproc" });
    expect(commitCapability(plan)).toMatchObject({ kind: "degraded", code: "ungated_local_lane" });
    const transport = new FakeTransport();
    await expectCode(client(transport).commit(plan), "ungated_local_lane");
    expect(transport.jobMutationCalls).toEqual([]);
  });

  it("preserves exact signature_required and lane_not_gated owner refusals without submitting a job", async () => {
    for (const [status, code, detail] of [
      [428, "hpcaccess.signature_required", "Site development-one runs this workflow under your own account there: sign the run in the R4 terminal (nothing ran)"],
      [403, "hpcaccess.lane_not_gated", "Site development-two resolves this local sbatch lane to user_account but it has no gated path; nothing ran"],
    ] as const) {
      const transport = new FakeTransport([
        bucketListCall(),
        { ...planCall(), status, code, rawBody: JSON.stringify({ detail }) },
      ]);
      const promise = client(transport).plan(definitionFixture(), { parameters: { bucket: BUCKET, marker: "fixture" } });
      await expect(promise).rejects.toBeInstanceOf(WorkflowOwnerRefusal);
      await expect(promise).rejects.toMatchObject({ status, code, message: detail, detail });
      expect(transport.jobMutationCalls).toEqual([]);
    }
  });

  it("does not claim site-specific readiness or production user-HPC acceptance", () => {
    expect(USER_HPC_BROWSER_CAPABILITY).toMatchObject({
      browserSigning: "unavailable",
      fallback: "use_r4_terminal_for_signing",
      productionUserHpcAcceptance: "not_claimed",
    });
    expect(workflowActionSupport("browser-signing")).toMatchObject({ supported: false, code: "requires_signed_intent" });
  });
});

describe("bounded action surface", () => {
  it("does not offer direct trigger, generic retry/resume/replay, workflow SSE or browser signing", () => {
    for (const action of ["direct-trigger", "retry", "resume", "replay", "events", "cancel"] as const) {
      expect(workflowActionSupport(action)).toMatchObject({ supported: false, code: "unsupported_action" });
    }
    const surface = client(new FakeTransport()) as unknown as Record<string, unknown>;
    for (const missing of ["trigger", "retry", "resume", "replay", "events", "sign", "driver", "store"]) {
      expect(surface[missing]).toBeUndefined();
    }
  });

  it("rejects malformed immutable refs locally instead of planning a default version", async () => {
    const transport = new FakeTransport();
    await expectCode(client(transport).describe(NAME), "immutable_version_required");
    await expectCode(client(transport).describe(`${NAME}@latest`), "invalid_workflow_version");
    expect(transport.calls).toEqual([]);
  });

  it("rejects a tampered plan before transport", async () => {
    const plan = planFixture();
    const tampered = { ...plan, outputBucket: "wf-runner-output" };
    const transport = new FakeTransport();
    await expectCode(client(transport).commit(tampered), "plan_binding_mismatch");
    expect(transport.calls).toEqual([]);
  });

  it("exposes local validation errors distinctly from owner refusals", () => {
    const local = new WorkflowClientError("output_bucket_required", "bucket required");
    expect(local).not.toBeInstanceOf(WorkflowOwnerRefusal);
  });
});
