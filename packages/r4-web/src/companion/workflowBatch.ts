/**
 * The runs of a chunked selection (ADR-115 D-7, slice S8), as the server
 * reports them.
 *
 * The server splits the selection by its site's and the workflow's limits, in
 * objects and in bytes, so this module only reads its answers: the split from
 * the plan, the parent and its chunks from a commit or a status. An older
 * server sends no `chunks`; both readers then return null.
 */

import { gatewayFetch } from "./gateway";

export interface WorkflowChunk {
  index: number;
  execution_id: string;
  status: string;
  items: number;
}

export interface ChunkedRunState {
  execution_id: string;
  /** Null in a commit's answer: the parent has only just started. */
  status: string | null;
  chunks: WorkflowChunk[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isChunk(value: unknown): value is WorkflowChunk {
  return isRecord(value)
    && typeof value.index === "number"
    && typeof value.execution_id === "string"
    && typeof value.status === "string"
    && typeof value.items === "number";
}

function chunkedRun(answer: unknown, status: string | null): ChunkedRunState | null {
  if (!isRecord(answer) || typeof answer.execution_id !== "string") return null;
  if (!Array.isArray(answer.chunks) || answer.chunks.length === 0) return null;
  return { execution_id: answer.execution_id, status, chunks: answer.chunks.filter(isChunk) };
}

/** How many objects each run of a plan takes; null for a plan of one run. */
export function plannedChunks(plan: unknown): number[] | null {
  const manifest = isRecord(plan) ? plan.input_manifest : null;
  const sizes = isRecord(manifest) ? manifest.chunks : null;
  if (!Array.isArray(sizes) || sizes.length === 0) return null;
  return sizes.every((size) => typeof size === "number") ? sizes : null;
}

/** The parent and chunks a commit started; null when it started one run. */
export function committedChunks(answer: unknown): ChunkedRunState | null {
  return chunkedRun(answer, null);
}

/** What the parent and its chunks do now. */
export async function fetchChunkedRun(executionId: string): Promise<ChunkedRunState> {
  const response = await gatewayFetch(
    `/gw/workflows/executions/${encodeURIComponent(executionId)}`,
  );
  if (!response.ok) {
    throw new Error(`Workflow status request failed: ${response.status} ${response.statusText}`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new Error("Malformed workflow status response: invalid JSON", { cause: error });
  }
  const execution = isRecord(payload) ? payload.execution : null;
  const status = isRecord(execution) && typeof execution.status === "string"
    ? execution.status
    : null;
  const run = chunkedRun(execution, status);
  if (!run) throw new Error("Malformed workflow status response: no chunks");
  return run;
}

/** Ask the server to cancel the parent and its whole chunk family. */
export async function cancelChunkedRun(executionId: string): Promise<void> {
  const response = await gatewayFetch(
    `/gw/workflows/executions/${encodeURIComponent(executionId)}/cancel`,
    { method: "POST" },
  );
  if (!response.ok) {
    throw new Error(`Workflow cancellation request failed: ${response.status} ${response.statusText}`);
  }
}
