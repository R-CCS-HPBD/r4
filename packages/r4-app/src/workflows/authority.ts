import { copyCanonicalJsonMetadata } from "./canonical-json";
import type { WorkflowPlan } from "./types";
import { WorkflowClientError } from "./types";

const PLAN_AUTHORITIES = new WeakMap<WorkflowPlan, WorkflowPlan>();

/** Deep DTO copy for display separation; the signed quote itself is never recomputed. */
export function copyWorkflowData<T>(value: T): T {
  const copy = structuredClone(value);
  copyCanonicalJsonMetadata(value, copy);
  return copy;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) deepFreeze(child, seen);
  return Object.freeze(value);
}

/** Retain a detached immutable quote of every parsed field, including presentation/admission inputs. */
export function registerPlanAuthority(plan: WorkflowPlan): WorkflowPlan {
  PLAN_AUTHORITIES.set(plan, deepFreeze(copyWorkflowData(plan)));
  return plan;
}

export function authoritativePlan(plan: WorkflowPlan): WorkflowPlan {
  const authority = PLAN_AUTHORITIES.get(plan);
  if (!authority) {
    throw new WorkflowClientError(
      "plan_binding_mismatch",
      "Refusing a workflow plan without its immutable parsed authority",
    );
  }
  return authority;
}
