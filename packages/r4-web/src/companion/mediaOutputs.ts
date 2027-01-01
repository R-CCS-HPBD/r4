/**
 * Server-built workflow execution outputs for the media Outputs pane.
 *
 * The manifest is fetched through the companion's authenticated gateway
 * boundary; storage locations and playback candidates remain server-supplied.
 */

import { HttpFailure } from "./format";
import { gatewayFetch } from "./gateway";

export interface ExecutionRun {
  execution_id: string;
  execution_status: string | null;
  [key: string]: unknown;
}

export interface RecentExecution {
  execution_id: string;
  status?: string | null;
  [key: string]: unknown;
}

export const RECENT_EXECUTIONS_PAGE_LIMIT = 50;

export interface RecentExecutionPageOptions {
  /** Maximum rows requested from the server (the route accepts 1–500). */
  limit?: number;
  /** Opaque cursor returned by the preceding page. */
  cursor?: string | null;
}

export interface RecentExecutionPage {
  executions: RecentExecution[];
  nextCursor: string | null;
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

function malformedExecutionList(detail: string): Error {
  return new Error(`Malformed workflow execution list: ${detail}`);
}

function parseRecentExecution(value: unknown, index: number): RecentExecution {
  if (!isRecord(value)) throw malformedExecutionList("execution rows must be objects");
  if (typeof value.execution_id !== "string") {
    throw malformedExecutionList(`execution ${index} 'execution_id' must be a string`);
  }
  if (value.status !== undefined && value.status !== null && typeof value.status !== "string") {
    throw malformedExecutionList(`execution ${index} 'status' must be a string or null`);
  }
  return value as RecentExecution;
}

function parseExecutionList(value: unknown): RecentExecution[] {
  if (!isRecord(value)) throw malformedExecutionList("expected an object");
  if (!Array.isArray(value.executions)) {
    throw malformedExecutionList("'executions' must be a list");
  }
  return value.executions.map((execution, index) => parseRecentExecution(execution, index));
}

function parseExecutionPage(value: unknown): RecentExecutionPage {
  const executions = parseExecutionList(value);
  if (!isRecord(value)) throw malformedExecutionList("expected an object");
  const cursor = value.next_cursor;
  if (cursor !== null && (typeof cursor !== "string" || cursor.length === 0)) {
    throw malformedExecutionList("'next_cursor' must be a non-empty string or null");
  }
  return { executions, nextCursor: cursor };
}

function executionListPath(options?: RecentExecutionPageOptions): string {
  if (options === undefined) return "/gw/workflows/executions";
  const limit = options.limit ?? RECENT_EXECUTIONS_PAGE_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw new Error("Workflow execution list limit must be an integer between 1 and 500.");
  }
  const query = new URLSearchParams({ limit: String(limit) });
  if (options.cursor !== undefined && options.cursor !== null) {
    if (typeof options.cursor !== "string" || options.cursor.length === 0) {
      throw new Error("Workflow execution list cursor must be a non-empty string.");
    }
    query.set("cursor", options.cursor);
  }
  return `/gw/workflows/executions?${query.toString()}`;
}

export function fetchRecentExecutions(): Promise<RecentExecution[]>;
export function fetchRecentExecutions(
  options: RecentExecutionPageOptions,
): Promise<RecentExecutionPage>;
/** Fetch recent executions, retaining the server cursor when paging. */
export async function fetchRecentExecutions(
  options?: RecentExecutionPageOptions,
): Promise<RecentExecution[] | RecentExecutionPage> {
  const response = await gatewayFetch(executionListPath(options));
  if (!response.ok) {
    throw new HttpFailure(
      `Workflow execution list request failed: ${response.status} ${response.statusText}`,
      response.status,
    );
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new Error("Malformed workflow execution list: invalid JSON", { cause: error });
  }
  return options === undefined ? parseExecutionList(payload) : parseExecutionPage(payload);
}

/** Fetch one execution's outputs manifest; throws on HTTP or payload errors. */
export async function fetchExecutionOutputs(
  executionId: string,
): Promise<ExecutionOutputsManifest> {
  const path = `/gw/workflows/executions/${encodeURIComponent(executionId)}/outputs`;
  const response = await gatewayFetch(path);
  if (!response.ok) {
    throw new HttpFailure(
      `Workflow outputs request failed: ${response.status} ${response.statusText}`, response.status,
    );
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new Error("Malformed workflow outputs manifest: invalid JSON", { cause: error });
  }
  return parseManifest(payload);
}
