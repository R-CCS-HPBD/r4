import { boundedGrantAdmission, laneAdmission, signedIntentAdmission } from "./admission";
import { authoritativePlan } from "./authority";
import { hasExactSignedPlanFields, isRecord, sameWorkflowJson, workflowRefLabel } from "./parse";
import type { CommitCapability, WorkflowAction, WorkflowPlan } from "./types";
import { WorkflowClientError } from "./types";

function bindingDigest(plan: WorkflowPlan): string {
  return typeof plan.signed.source_sha256 === "string" ? plan.signed.source_sha256 : "";
}

export function assertPlanIntegrity(plan: WorkflowPlan): void {
  if (!hasExactSignedPlanFields(plan.signed) || !isRecord(plan.signed.parameters)) {
    throw new WorkflowClientError("plan_binding_mismatch", "The signed plan has unknown or missing executable fields");
  }
  const authority = authoritativePlan(plan);
  const binding = [
    sameWorkflowJson(plan, authority),
    plan.signed.workflow_name === plan.ref.name,
    plan.signed.version === plan.ref.version,
    plan.signed.project_id === plan.projectId,
    plan.signed.user_id === plan.userId,
    plan.signed.expires_at === plan.expiresAt,
    bindingDigest(plan) === plan.sourceSha256,
    plan.signed.lane === plan.lane,
    sameWorkflowJson(plan.signed.partition, plan.partition),
    sameWorkflowJson(plan.signed.account, plan.account),
    sameWorkflowJson(plan.signed.gpu_steps, plan.gpuSteps),
    sameWorkflowJson(plan.signed.max_wall_seconds, plan.maxWallSeconds),
    sameWorkflowJson(plan.signed.max_gpu_hours, plan.maxGpuHours),
    sameWorkflowJson(plan.signed.parameters, plan.parameters),
    sameWorkflowJson(plan.signed.input_files, plan.inputFiles),
    plan.signed.parameters.bucket === plan.bucket,
    plan.outputBucket === `${plan.bucket}-output`,
    /^[0-9a-f]{64}$/.test(plan.digest),
    plan.planId === `plan-${plan.digest.slice(0, 24)}`,
  ];
  if (binding.includes(false)) {
    throw new WorkflowClientError(
      "plan_binding_mismatch",
      "Refusing to submit a plan whose signed inputs, immutable run, placement or caller-owned bucket changed",
    );
  }
}

/** Pure admission projection. No request, job, signature or site-readiness claim. */
export function commitCapability(plan: WorkflowPlan): CommitCapability {
  assertPlanIntegrity(plan);
  const authority = authoritativePlan(plan);
  const lane = laneAdmission(authority);
  if (lane) return lane;
  if (authority.requiresIntent && authority.grantId === null) {
    return signedIntentAdmission(authority, workflowRefLabel(authority.ref));
  }
  if (authority.requiresIntent) return boundedGrantAdmission(authority);
  return {
    kind: "commit",
    code: "manual_commit",
    planId: authority.planId,
    grantId: null,
    userAccount: false,
    message: "Explicitly commit this exact signed plan once; recommit uses the same plan idempotency key.",
  };
}

const SUPPORTED = new Set([
  "describe",
  "list-buckets",
  "create-bucket",
  "plan",
  "commit",
  "recommit",
  "status",
  "approve",
  "results",
  "outputs",
  "download",
]);

/** Deliberate degrade for actions that have no bounded browser implementation here. */
export function workflowActionSupport(action: WorkflowAction): { supported: boolean; code: string; message: string } {
  if (SUPPORTED.has(action)) return { supported: true, code: "owner_route", message: "Wired to an existing owner route." };
  return {
    supported: false,
    code: action === "browser-signing" ? "requires_signed_intent" : "unsupported_action",
    message:
      action === "browser-signing"
        ? "Use the R4 terminal for signing; the browser never collects an HPC key, password or token."
        : `${action} is not offered by this bounded client; no trigger, retry, resume, replay, scheduler or SSE fallback is invented.`,
  };
}
