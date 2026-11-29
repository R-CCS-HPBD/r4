import type { CommitCapability, WorkflowPlan } from "./types";

const SANDBOXED_LANES = new Set(["podman-staged", "slurm", "slurm-remote"]);
const LOCAL_IN_PROCESS_LANES = new Set(["inproc", "in_process", "local"]);

function degraded(
  plan: WorkflowPlan,
  code: "requires_signed_intent" | "ungated_local_lane" | "unsupported_lane",
  message: string,
): CommitCapability {
  return {
    kind: "degraded",
    code,
    action: code === "requires_signed_intent" ? "use_r4_terminal_for_signing" : "use_sandboxed_owner_lane",
    planId: plan.planId,
    userAccount: plan.requiresIntent,
    productionUserHpcAcceptance: "not_claimed",
    message,
  };
}

export function laneAdmission(plan: WorkflowPlan): CommitCapability | null {
  const executable = plan.steps.filter((step) => !step.gate);
  if (executable.some((step) => LOCAL_IN_PROCESS_LANES.has(step.lane))) {
    return degraded(
      plan,
      "ungated_local_lane",
      "This fresh uploaded-step run resolves to a local in-process lane. No browser commit is offered; select an owner-configured sandboxed lane.",
    );
  }
  const unknown = executable.find((step) => !SANDBOXED_LANES.has(step.lane));
  if (executable.length > 0 && !unknown) return null;
  return degraded(
    plan,
    "unsupported_lane",
    `This client accepts only explicit sandboxed executable steps${unknown ? `; received ${unknown.lane}` : "; none were planned"}.`,
  );
}

export function boundedGrantAdmission(plan: WorkflowPlan): CommitCapability {
  return {
    kind: "commit",
    code: "bounded_grant_commit",
    planId: plan.planId,
    grantId: plan.grantId,
    userAccount: true,
    message: "UMRS must re-admit this exact signed plan through its one covering bounded grant. This is not production user-HPC acceptance.",
  };
}

export function signedIntentAdmission(plan: WorkflowPlan, refLabel: string): CommitCapability {
  return degraded(
    plan,
    "requires_signed_intent",
    `${refLabel} resolves to user_account. Signing belongs in the R4 terminal; nothing was submitted and no HPC secret belongs in browser storage.`,
  );
}
