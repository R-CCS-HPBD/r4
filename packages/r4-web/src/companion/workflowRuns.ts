/**
 * Authenticated workflow planning, explicit commit, and execution diagnostics.
 *
 * Planning only returns the server plan for review. Commit is a separate call
 * and always sends that plan with automatic execution disabled.
 */

import { gatewayFetch } from "./gateway";

export type WorkflowInput = Record<string, unknown>;
export type WorkflowPlan = Record<string, unknown>;
export type WorkflowCommitResult = Record<string, unknown>;
export type WorkflowErrors = Record<string, unknown>;
export type WorkflowLogs = Record<string, unknown>;

type WorkflowOperation = "plan" | "commit";
type WorkflowDiagnostic = "errors" | "logs";

async function postWorkflow<T>(
  name: string,
  operation: WorkflowOperation,
  body: WorkflowInput,
): Promise<T> {
  const path = `/gw/workflows/${encodeURIComponent(name)}/${operation}`;
  const response = await gatewayFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`Workflow ${operation} request failed: ${response.status} ${response.statusText}`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new Error(`Malformed workflow ${operation} response: invalid JSON`, { cause: error });
  }
  return payload as T;
}

/** Create a plan for review; this never commits or starts the workflow. */
export async function planWorkflow(name: string, input: WorkflowInput): Promise<WorkflowPlan> {
  return postWorkflow<WorkflowPlan>(name, "plan", input);
}

/** Explicitly commit a reviewed plan without enabling automatic execution. */
export async function commitWorkflow(
  name: string,
  plan: WorkflowPlan,
): Promise<WorkflowCommitResult> {
  return postWorkflow<WorkflowCommitResult>(name, "commit", { ...plan, auto: false });
}

async function getWorkflowDiagnostic<T>(
  executionId: string,
  diagnostic: WorkflowDiagnostic,
  tail: number,
): Promise<T> {
  const id = encodeURIComponent(executionId);
  const query = encodeURIComponent(String(tail));
  const response = await gatewayFetch(
    `/gw/workflows/executions/${id}/${diagnostic}?tail=${query}`,
  );
  if (!response.ok) {
    throw new Error(
      `Workflow ${diagnostic} request failed: ${response.status} ${response.statusText}`,
    );
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new Error(`Malformed workflow ${diagnostic} response: invalid JSON`, { cause: error });
  }
  return payload as T;
}

/** Read server-owned execution errors through the authenticated gateway. */
export async function fetchWorkflowErrors(
  executionId: string,
  tail = 50,
): Promise<WorkflowErrors> {
  return getWorkflowDiagnostic<WorkflowErrors>(executionId, "errors", tail);
}

/** Read server-owned execution logs through the authenticated gateway. */
export async function fetchWorkflowLogs(executionId: string, tail = 50): Promise<WorkflowLogs> {
  return getWorkflowDiagnostic<WorkflowLogs>(executionId, "logs", tail);
}
