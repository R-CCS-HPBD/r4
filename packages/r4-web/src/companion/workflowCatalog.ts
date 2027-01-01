/**
 * The workflows this caller may run, for the name field of the Run pane.
 *
 * The server owns the catalog (`workflow_list`). Rows without a usable name
 * are dropped; nothing is invented when the list cannot be read.
 */

import { gatewayFetch } from "./gateway";

export interface WorkflowCatalogEntry {
  name: string;
  version: string;
  description: string;
  versions: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function catalogEntry(row: unknown): WorkflowCatalogEntry | null {
  if (!isRecord(row) || !text(row.name).trim()) return null;
  const versions = Array.isArray(row.versions)
    ? row.versions.filter((version): version is string => typeof version === "string")
    : [];
  return {
    name: text(row.name),
    version: text(row.version),
    description: text(row.description),
    versions,
  };
}

/** One entry per workflow name, in the server's order. */
export async function listWorkflows(): Promise<WorkflowCatalogEntry[]> {
  const response = await gatewayFetch("/gw/workflows");
  if (!response.ok) {
    throw new Error(`Workflow list request failed: ${response.status} ${response.statusText}`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new Error("Malformed workflow list: invalid JSON", { cause: error });
  }
  if (!isRecord(payload) || !Array.isArray(payload.workflows)) {
    throw new Error("Malformed workflow list: 'workflows' must be a list");
  }
  const seen = new Set<string>();
  const entries: WorkflowCatalogEntry[] = [];
  for (const row of payload.workflows) {
    const entry = catalogEntry(row);
    if (entry === null || seen.has(entry.name)) continue;
    seen.add(entry.name);
    entries.push(entry);
  }
  return entries;
}
