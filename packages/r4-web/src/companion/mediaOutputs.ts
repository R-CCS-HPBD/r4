/**
 * Server-built workflow execution outputs for the media Outputs pane.
 *
 * The manifest is fetched through the companion's authenticated gateway
 * boundary; storage locations and playback candidates remain server-supplied.
 */

import { gatewayFetch } from "./gateway";

export interface ExecutionRun {
  execution_id: string;
  execution_status: string | null;
  [key: string]: unknown;
}

export interface PlaybackCandidate {
  bucket?: string | null;
  key?: string | null;
  kind?: string | null;
  [key: string]: unknown;
}

export interface ExecutionOutput {
  step: string;
  bucket: string;
  key: string;
  size?: number | null;
  provenance?: Record<string, unknown> | null;
  evidence_keys?: string[];
  playback_candidates?: PlaybackCandidate[];
  [key: string]: unknown;
}

export interface ExecutionOutputsManifest extends ExecutionRun {
  outputs_source: string;
  outputs: ExecutionOutput[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function malformed(detail: string): Error {
  return new Error(`Malformed workflow outputs manifest: ${detail}`);
}

function requireString(record: Record<string, unknown>, field: string, label: string): void {
  if (typeof record[field] !== "string") {
    throw malformed(`${label} '${field}' must be a string`);
  }
}

function validateOptionalString(
  record: Record<string, unknown>,
  field: string,
  label: string,
): void {
  const value = record[field];
  if (value !== undefined && value !== null && typeof value !== "string") {
    throw malformed(`${label} '${field}' must be a string or null`);
  }
}

function validatePlaybackCandidates(output: Record<string, unknown>): void {
  const candidates = output.playback_candidates;
  if (candidates === undefined) return;
  if (!Array.isArray(candidates)) {
    throw malformed("'playback_candidates' must be a list");
  }
  for (const [index, candidate] of candidates.entries()) {
    if (!isRecord(candidate)) {
      throw malformed("playback candidates must be objects");
    }
    for (const field of ["bucket", "key", "kind"]) {
      validateOptionalString(candidate, field, `playback candidate ${index}`);
    }
  }
}

function validateEvidenceKeys(output: Record<string, unknown>): void {
  const evidenceKeys = output.evidence_keys;
  if (evidenceKeys === undefined) return;
  if (!Array.isArray(evidenceKeys) || !evidenceKeys.every((key) => typeof key === "string")) {
    throw malformed("output 'evidence_keys' must be a list of strings");
  }
}

function validateOutput(value: unknown): void {
  if (!isRecord(value)) {
    throw malformed("output rows must be objects");
  }
  for (const field of ["step", "bucket", "key"]) requireString(value, field, "output");
  if (value.size !== undefined && value.size !== null && typeof value.size !== "number") {
    throw malformed("output 'size' must be a number or null");
  }
  if (
    value.provenance !== undefined &&
    value.provenance !== null &&
    !isRecord(value.provenance)
  ) {
    throw malformed("output 'provenance' must be an object or null");
  }
  validateEvidenceKeys(value);
  validatePlaybackCandidates(value);
}

function parseManifest(value: unknown): ExecutionOutputsManifest {
  if (!isRecord(value)) throw malformed("expected an object");
  requireString(value, "execution_id", "manifest");
  if (value.execution_status !== null && typeof value.execution_status !== "string") {
    throw malformed("manifest 'execution_status' must be a string or null");
  }
  requireString(value, "outputs_source", "manifest");
  if (!Array.isArray(value.outputs)) throw malformed("'outputs' must be a list");
  for (const output of value.outputs) validateOutput(output);
  return value as ExecutionOutputsManifest;
}

/** Fetch one execution's outputs manifest; throws on HTTP or payload errors. */
export async function fetchExecutionOutputs(
  executionId: string,
): Promise<ExecutionOutputsManifest> {
  const path = `/gw/workflows/executions/${encodeURIComponent(executionId)}/outputs`;
  const response = await gatewayFetch(path);
  if (!response.ok) {
    throw new Error(`Workflow outputs request failed: ${response.status} ${response.statusText}`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new Error("Malformed workflow outputs manifest: invalid JSON", { cause: error });
  }
  return parseManifest(payload);
}
