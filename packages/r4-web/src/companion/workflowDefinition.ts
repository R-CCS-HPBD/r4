/**
 * Registered workflow definition packages for the media Run pane.
 *
 * The server owns the selection contract. This client returns that declaration
 * unchanged, or null when the package has none; it never supplies defaults or
 * plans/commits a run.
 */

import { gatewayFetch } from "./gateway";

export type WorkflowSelection = Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function packageSelection(payload: unknown): WorkflowSelection | null {
  if (!isRecord(payload)) {
    throw new Error("Malformed workflow definition package: expected an object");
  }
  if (!("selection" in payload)) return null;
  if (!isRecord(payload.selection)) {
    throw new Error("Malformed workflow definition package: 'selection' must be an object");
  }
  return payload.selection;
}

/** Fetch a registered workflow's server-declared selection contract. */
export async function fetchWorkflowSelection(
  name: string,
  version?: string,
): Promise<WorkflowSelection | null> {
  const query = version === undefined ? "" : `?${new URLSearchParams({ version }).toString()}`;
  const path = `/gw/workflows/${encodeURIComponent(name)}/package${query}`;
  const response = await gatewayFetch(path);
  if (!response.ok) {
    throw new Error(
      `Workflow definition package request failed: ${response.status} ${response.statusText}`,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new Error("Malformed workflow definition package: invalid JSON", { cause: error });
  }
  return packageSelection(payload);
}
