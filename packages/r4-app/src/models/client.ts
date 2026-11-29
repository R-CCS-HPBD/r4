/** Read the three browser-reachable owner inventories and the embedding diagnostic. */

import { buildModelServiceInventory } from "./capability-inventory";
import {
  EMBEDDING_TIMEOUT_MS,
  MAX_EMBEDDING_INPUT_CHARS,
  MODEL_SERVICE_ROUTES,
  ModelServicesError,
} from "./transport";
import type { ModelServicesErrorCode, ModelServicesTransport } from "./transport";
import type { ModelServiceInventory, ModelServiceInventoryInput, ModelServiceRow, ModelServiceSource } from "./types";

export type DiscoverySource = Exclude<ModelServiceSource, "agentModels">;

export interface ModelServiceSourceRead {
  source: DiscoverySource;
  state: "received" | "read_failed";
  /** Static transport category, never a server exception or response detail. */
  failure: ModelServicesErrorCode | null;
  httpStatus: number | null;
}

export interface ModelServicesDiscovery {
  inventory: ModelServiceInventory;
  reads: readonly ModelServiceSourceRead[];
}

interface SourceReadResult {
  receipt: ModelServiceSourceRead;
  body?: unknown;
}

export interface DiscoveryOptions {
  transport: ModelServicesTransport;
  projectId: string;
  signal?: AbortSignal;
}

const DISCOVERY_PATHS = {
  connectInfo: MODEL_SERVICE_ROUTES.connectInfo,
  registry: MODEL_SERVICE_ROUTES.registry,
  servedModels: MODEL_SERVICE_ROUTES.servedModels,
} as const;

const DISCOVERY_SOURCES = Object.keys(DISCOVERY_PATHS) as DiscoverySource[];

function errorCode(error: unknown): ModelServicesErrorCode {
  return error instanceof ModelServicesError ? error.code : "network_error";
}

function errorStatus(error: unknown): number | null {
  return error instanceof ModelServicesError ? error.status : null;
}

async function readSource(options: DiscoveryOptions, source: DiscoverySource): Promise<SourceReadResult> {
  try {
    const response = await options.transport.request({
      method: "GET",
      path: DISCOVERY_PATHS[source],
      projectId: options.projectId,
      signal: options.signal,
    });
    return { receipt: { source, state: "received", failure: null, httpStatus: response.status }, body: response.body };
  } catch (error) {
    if (errorCode(error) === "aborted") throw error;
    return { receipt: { source, state: "read_failed", failure: errorCode(error), httpStatus: errorStatus(error) } };
  }
}

function valueFor(results: readonly SourceReadResult[], source: DiscoverySource): unknown {
  return results.find((result) => result.receipt.source === source)?.body;
}

/** No ACP result is inferred from the OpenAI served-model list. */
export async function loadModelServices(options: DiscoveryOptions): Promise<ModelServicesDiscovery> {
  const results = await Promise.all(DISCOVERY_SOURCES.map((source) => readSource(options, source)));
  const input: ModelServiceInventoryInput = {
    connectInfo: valueFor(results, "connectInfo"),
    registry: valueFor(results, "registry"),
    servedModels: valueFor(results, "servedModels"),
  };
  return { inventory: buildModelServiceInventory(input), reads: results.map((result) => result.receipt) };
}

export interface EmbeddingReceipt {
  vectorCount: number;
  dimension: number;
}

export interface EmbeddingOptions extends DiscoveryOptions {
  model: string;
  input: string;
}

function invalidEmbedding(): ModelServicesError {
  return new ModelServicesError("invalid_embedding_response", "The embedding owner returned an invalid vector response");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function vectorDimensions(data: readonly unknown[]): number[] {
  return data.map((value) => {
    const row = asRecord(value);
    if (!Array.isArray(row?.embedding) || row.embedding.length === 0 || row.embedding.length > 65_536) throw invalidEmbedding();
    if (!row.embedding.every((coordinate) => typeof coordinate === "number" && Number.isFinite(coordinate))) throw invalidEmbedding();
    return row.embedding.length;
  });
}

/** Return aggregate dimensions only; coordinates are discarded immediately. */
export function parseEmbeddingReceipt(body: unknown): EmbeddingReceipt {
  const data = asRecord(body)?.data;
  if (!Array.isArray(data) || data.length === 0 || data.length > 64) throw invalidEmbedding();
  const dimensions = vectorDimensions(data);
  if (!dimensions.every((dimension) => dimension === dimensions[0])) throw invalidEmbedding();
  return { vectorCount: dimensions.length, dimension: dimensions[0]! };
}

function validateEmbedding(options: EmbeddingOptions): void {
  if (!options.model.trim() || options.model.length > 512 || !options.input.trim() || options.input.length > MAX_EMBEDDING_INPUT_CHARS) {
    throw new ModelServicesError("invalid_request", "A model reference and bounded embedding input are required");
  }
}

/** The real OpenAI-compatible owner route; this is not a RAG retrieval call. */
export async function diagnoseEmbedding(options: EmbeddingOptions): Promise<EmbeddingReceipt> {
  validateEmbedding(options);
  const response = await options.transport.request({
    method: "POST",
    path: MODEL_SERVICE_ROUTES.embeddings,
    projectId: options.projectId,
    body: { model: options.model, input: options.input },
    signal: options.signal,
    timeoutMs: EMBEDDING_TIMEOUT_MS,
  });
  return parseEmbeddingReceipt(response.body);
}

/** Prefer the exact served id supplied by UMRS; otherwise use an advertised role alias. */
export function embeddingModelRef(row: ModelServiceRow): string | null {
  if (row.interactions.invoke.status !== "available" || row.interactions.invoke.contract !== "openai_embeddings") return null;
  return row.servedRefs[0] ?? row.serviceRef;
}
