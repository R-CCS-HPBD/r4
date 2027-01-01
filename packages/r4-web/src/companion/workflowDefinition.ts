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

/** A refused package request; `status` lets the view say what to do next. */
export class WorkflowPackageRequestError extends Error {
  readonly status: number;

  constructor(status: number, statusText: string) {
    super(`Workflow definition package request failed: ${status} ${statusText}`);
    this.name = "WorkflowPackageRequestError";
    this.status = status;
  }
}

export interface WorkflowPackage {
  /** The selection contract, or null when the package has none. */
  selection: WorkflowSelection | null;
  /** The JSON Schema of the workflow's parameters; null when not declared. */
  parameterSchema: Record<string, unknown> | null;
  description: string;
  /** The version this package describes; empty when the server names none. */
  version: string;
  versions: string[];
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function describePackage(payload: unknown): WorkflowPackage {
  const selection = packageSelection(payload);
  const record = payload as Record<string, unknown>;
  return {
    selection,
    parameterSchema: isRecord(record.parameter_schema) ? record.parameter_schema : null,
    description: typeof record.description === "string" ? record.description : "",
    version: typeof record.version === "string" ? record.version : "",
    versions: stringList(record.versions),
  };
}

/** Fetch what a registered workflow declares: its inputs and selection contract. */
export async function fetchWorkflowPackage(
  name: string,
  version?: string,
): Promise<WorkflowPackage> {
  const query = version === undefined ? "" : `?${new URLSearchParams({ version }).toString()}`;
  const path = `/gw/workflows/${encodeURIComponent(name)}/package${query}`;
  const response = await gatewayFetch(path);
  if (!response.ok) {
    throw new WorkflowPackageRequestError(response.status, response.statusText);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new Error("Malformed workflow definition package: invalid JSON", { cause: error });
  }
  return describePackage(payload);
}

/** Fetch a registered workflow's server-declared selection contract. */
export async function fetchWorkflowSelection(
  name: string,
  version?: string,
): Promise<WorkflowSelection | null> {
  return (await fetchWorkflowPackage(name, version)).selection;
}
