import { describe, expect, it } from "vitest";

import { commitCapability } from "../../src/workflows/capability";
import { createWorkflowClient } from "../../src/workflows/client";
import { parsePlan } from "../../src/workflows/parse";
import { projectPlan } from "../../src/workflows/projection";
import type { JsonRecord, WorkflowPlan } from "../../src/workflows/types";
import {
  BUCKET,
  bucketPair,
  commitCall,
  definitionFixture,
  DIGEST,
  FakeTransport,
  GRANT_ID,
  planBody,
  planFixture,
  PROJECT,
  PRINCIPAL,
} from "./fixtures";

function client(transport: FakeTransport) {
  return createWorkflowClient({ transport, projectId: PROJECT, principal: PRINCIPAL });
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ name: "WorkflowClientError", code });
}

function expectCodeSync(operation: () => unknown, code: string): void {
  let thrown: unknown;
  try {
    operation();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toMatchObject({ name: "WorkflowClientError", code });
}

function nestedPlan(): WorkflowPlan {
  const parameters: JsonRecord = {
    bucket: BUCKET,
    marker: "fixture",
    placement: { lane: "podman-staged", node: { partition: "gpu" } },
    resources: { objects: [{ name: "scratch", limits: { cpu: 2, labels: ["a", "b"] } }] },
  };
  const inputFiles = ["raw/a.dat", "raw/b.dat"];
  const body = planBody({
    signed: { parameters: structuredClone(parameters), input_files: [...inputFiles] },
  });
  return parsePlan(body, definitionFixture(), bucketPair(), PRINCIPAL, PROJECT, { parameters, inputFiles });
}

function expectedOriginalCommit(signed: JsonRecord) {
  const expected = commitCall();
  expected.body = { signed, digest: DIGEST, auto: false };
  return expected;
}

describe("second-review immutable plan authority", () => {
  it("does not let an in-process executable step become committable by editing its displayed lane", async () => {
    const plan = planFixture({ lane: "inproc" });
    const signedBefore = structuredClone(plan.signed);
    plan.steps[1]!.lane = "podman-staged";

    expectCodeSync(() => commitCapability(plan), "plan_binding_mismatch");
    expectCodeSync(() => projectPlan(plan), "plan_binding_mismatch");
    const transport = new FakeTransport();
    await expectCode(client(transport).commit(plan), "plan_binding_mismatch");
    expect(transport.calls).toEqual([]);
    expect(plan.signed).toEqual(signedBefore);
  });

  it.each([
    {
      name: "nested signed placement",
      mutate: (plan: WorkflowPlan) => {
        ((plan.signed.parameters as JsonRecord).placement as JsonRecord).lane = "inproc";
      },
    },
    {
      name: "nested presentation resource object",
      mutate: (plan: WorkflowPlan) => {
        const resources = plan.parameters.resources as JsonRecord;
        const objects = resources.objects as JsonRecord[];
        (objects[0]!.limits as JsonRecord).cpu = 99;
      },
    },
    {
      name: "a presentation input-file array element",
      mutate: (plan: WorkflowPlan) => {
        (plan.inputFiles as string[])[0] = "raw/attacker.dat";
      },
    },
  ])("refuses $name mutation before capability or HTTP", async ({ mutate }) => {
    const plan = nestedPlan();
    mutate(plan);

    expectCodeSync(() => commitCapability(plan), "plan_binding_mismatch");
    const transport = new FakeTransport();
    await expectCode(client(transport).commit(plan), "plan_binding_mismatch");
    expect(transport.calls).toEqual([]);
  });

  it("keeps projected nested parameters and input files from changing the exact outbound signed quote", async () => {
    const plan = nestedPlan();
    const signedBefore = structuredClone(plan.signed);
    const projection = projectPlan(plan);
    const resources = projection.parameters.resources as JsonRecord;
    const objects = resources.objects as JsonRecord[];
    (objects[0]!.limits as JsonRecord).cpu = 99;
    (projection.inputFiles as string[])[1] = "raw/attacker.dat";

    const transport = new FakeTransport([expectedOriginalCommit(signedBefore)]);
    await expect(client(transport).commit(plan)).resolves.toMatchObject({ planId: plan.planId });
    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0]?.body).toEqual({ signed: signedBefore, digest: DIGEST, auto: false });
    expect(plan.signed).toEqual(signedBefore);
  });

  it("refuses to launder a mutated presentation DTO into a commit plan without transport", async () => {
    const plan = nestedPlan();
    const projection = projectPlan(plan);
    ((projection.parameters.placement as JsonRecord).node as JsonRecord).partition = "attacker";
    (projection.inputFiles as string[]).reverse();
    const laundered = { ...plan, parameters: projection.parameters, inputFiles: projection.inputFiles };
    const transport = new FakeTransport();

    await expectCode(client(transport).commit(laundered), "plan_binding_mismatch");
    expect(transport.calls).toEqual([]);
  });
});

describe("accountless signed placement", () => {
  function accountlessGrantPlan() {
    return planFixture({
      lane: "slurm-remote",
      requires_intent: true,
      grant_id: GRANT_ID,
      account: "",
      signed: { account: "" },
    });
  }

  it("preserves the signed empty account string in the plan and its confirmation projection", () => {
    const plan = accountlessGrantPlan();
    expect(plan.account).toBe("");
    expect(projectPlan(plan)).toMatchObject({
      account: "",
      capability: { kind: "commit", code: "bounded_grant_commit", grantId: GRANT_ID },
    });
  });

  it("allows the initial bounded-grant commit and posts the original empty-account signed plan", async () => {
    const plan = accountlessGrantPlan();
    const signedBefore = structuredClone(plan.signed);
    const expected = commitCall(false, { grant_id: GRANT_ID });
    expected.body = { signed: signedBefore, digest: DIGEST, auto: false };
    const transport = new FakeTransport([expected]);

    await expect(client(transport).commit(plan)).resolves.toMatchObject({ grantId: GRANT_ID });
    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0]?.body).toEqual({ signed: signedBefore, digest: DIGEST, auto: false });
    expect((transport.calls[0]?.body?.signed as JsonRecord).account).toBe("");
  });
});
