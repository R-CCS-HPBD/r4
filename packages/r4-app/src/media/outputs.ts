/**
 * Server-built workflow execution outputs for the next app's media views.
 *
 * The gateway owns the manifest, including storage references and playback
 * candidates. This client only validates and returns that response; it never
 * derives an object-storage location or a playback URL.
 */

import type { ApiFetch } from "../types";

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

export interface ExecutionOutputsManifest {
  execution_id: string;
  execution_status: string | null;
  outputs_source: string;
  outputs: ExecutionOutput[];
  status?: string;
  [key: string]: unknown;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function malformed(detail: string): Error {
  return new Error(`Malformed workflow outputs manifest: ${detail}`);
}

function requireRecord(value: unknown, label: string): JsonRecord {
  if (!isRecord(value)) throw malformed(`${label} must be an object`);
  return value;
}

function requireString(record: JsonRecord, field: string, label: string): string {
  const value = record[field];
  if (typeof value !== "string") throw malformed(`${label} '${field}' must be a string`);
  return value;
}

function requireNullableString(record: JsonRecord, field: string, label: string): void {
  const value = record[field];
  if (value !== null && typeof value !== "string") {
    throw malformed(`${label} '${field}' must be a string or null`);
  }
}

function validateOptionalString(record: JsonRecord, field: string, label: string): void {
  const value = record[field];
  if (value !== undefined && value !== null && typeof value !== "string") {
    throw malformed(`${label} '${field}' must be a string or null`);
  }
}

function validateOptionalSize(output: JsonRecord, label: string): void {
  const size = output.size;
  if (size !== undefined && size !== null && (typeof size !== "number" || !Number.isFinite(size))) {
    throw malformed(`${label} 'size' must be a finite number or null`);
  }
}

function validateOptionalProvenance(output: JsonRecord, label: string): void {
  const provenance = output.provenance;
  if (provenance !== undefined && provenance !== null && !isRecord(provenance)) {
    throw malformed(`${label} 'provenance' must be an object or null`);
  }
}

function validateOptionalEvidenceKeys(output: JsonRecord, label: string): void {
  const keys = output.evidence_keys;
  if (keys === undefined) return;
  if (!Array.isArray(keys) || keys.some((key) => typeof key !== "string")) {
    throw malformed(`${label} 'evidence_keys' must be an array of strings`);
  }
}

function parsePlaybackCandidate(value: unknown, label: string): PlaybackCandidate {
  const candidate = requireRecord(value, label);
  for (const field of ["bucket", "key", "kind"] as const) {
    validateOptionalString(candidate, field, label);
  }
  return { ...candidate };
}

function parsePlaybackCandidates(value: unknown, label: string): PlaybackCandidate[] {
  if (!Array.isArray(value)) throw malformed(`${label} must be an array`);
  return value.map((candidate, index) => parsePlaybackCandidate(candidate, `${label}[${index}]`));
}

function parseOutput(value: unknown, index: number): ExecutionOutput {
  const label = `outputs[${index}]`;
  const output = requireRecord(value, label);
  requireString(output, "step", label);
  requireString(output, "bucket", label);
  requireString(output, "key", label);
  validateOptionalSize(output, label);
  validateOptionalProvenance(output, label);
  validateOptionalEvidenceKeys(output, label);
  const candidates = output.playback_candidates;
  return {
    ...output,
    ...(candidates === undefined ? {} : { playback_candidates: parsePlaybackCandidates(candidates, `${label}.playback_candidates`) }),
  } as ExecutionOutput;
}

/** Validate a server manifest without discarding extension metadata. */
export function parseExecutionOutputsManifest(payload: unknown): ExecutionOutputsManifest {
  const manifest = requireRecord(payload, "manifest");
  requireString(manifest, "execution_id", "manifest");
  requireNullableString(manifest, "execution_status", "manifest");
  requireString(manifest, "outputs_source", "manifest");
  validateOptionalString(manifest, "status", "manifest");
  if (!Array.isArray(manifest.outputs)) throw malformed("manifest 'outputs' must be an array");
  return {
    ...manifest,
    outputs: manifest.outputs.map(parseOutput),
  } as ExecutionOutputsManifest;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  if (signal.reason !== undefined) throw signal.reason;
  throw new DOMException("The workflow outputs request was aborted", "AbortError");
}

/** The server refused the outputs request: the status is kept so that the
 * page can say "no such run" for a 404 instead of showing a number. */
export class OutputsRequestError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Workflow outputs request failed: ${status}`);
    this.name = "OutputsRequestError";
    this.status = status;
  }
}

/** Fetch one execution's outputs through the authenticated same-origin gateway. */
export async function fetchExecutionOutputs(
  fetch: ApiFetch,
  executionId: string,
  signal?: AbortSignal,
): Promise<ExecutionOutputsManifest> {
  throwIfAborted(signal);
  const path = `/gw/workflows/executions/${encodeURIComponent(executionId)}/outputs`;
  const response = await fetch(path, {
    method: "GET",
    headers: { accept: "application/json" },
    credentials: "same-origin",
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new OutputsRequestError(response.status);
  const body = await response.text();
  throwIfAborted(signal);
  let payload: unknown;
  try {
    payload = JSON.parse(body) as unknown;
  } catch (error) {
    throw new Error("Malformed workflow outputs manifest: invalid JSON", { cause: error });
  }
  const manifest = parseExecutionOutputsManifest(payload);
  if (manifest.execution_id !== executionId) {
    throw new Error(
      `Workflow outputs manifest execution_id mismatch: expected '${executionId}', received '${manifest.execution_id}'`,
    );
  }
  return manifest;
}
