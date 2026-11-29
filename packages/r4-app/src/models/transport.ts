/** Same-origin, cookie-credentialed transport for the model owner routes. */

import type { FetchLike, ResponseLike } from "../ui";

export const MODEL_SERVICE_ROUTES = {
  connectInfo: "/gw/ops/connect-info",
  registry: "/gw/models?limit=1000",
  servedModels: "/gw/llm/v1/models",
  embeddings: "/gw/llm/v1/embeddings",
} as const;

export const DISCOVERY_TIMEOUT_MS = 10_000;
export const EMBEDDING_TIMEOUT_MS = 20_000;
export const MAX_EMBEDDING_INPUT_CHARS = 2_048;
const MAX_OWNER_RESPONSE_CHARS = 2_000_000;

export interface ModelServicesFetchInit {
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  credentials: "same-origin";
  cache: "no-store";
  signal?: AbortSignal;
}

/** FetchLike plus the standard optional AbortSignal used by this bounded client. */
export type ModelServicesFetch = (url: string, init: ModelServicesFetchInit) => Promise<ResponseLike>;
export type ModelServicesFetchLike = FetchLike | ModelServicesFetch;
export type ModelServicesPath = (typeof MODEL_SERVICE_ROUTES)[keyof typeof MODEL_SERVICE_ROUTES];

export type ModelServicesErrorCode =
  | "aborted"
  | "timeout"
  | "network_error"
  | "http_error"
  | "invalid_json"
  | "response_too_large"
  | "invalid_request"
  | "invalid_embedding_response";

/** Only safe codes/numeric status escape this boundary; owner text never does. */
export class ModelServicesError extends Error {
  constructor(
    readonly code: ModelServicesErrorCode,
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = "ModelServicesError";
  }
}

export interface ModelServicesRequest {
  method: "GET" | "POST";
  path: ModelServicesPath;
  projectId: string;
  body?: Readonly<Record<string, unknown>>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface ModelServicesResponse {
  status: number;
  body: unknown;
}

export interface ModelServicesTransport {
  request(request: ModelServicesRequest): Promise<ModelServicesResponse>;
}

function failure(code: ModelServicesErrorCode, message: string, status: number | null = null): ModelServicesError {
  return new ModelServicesError(code, message, status);
}

function requestHeaders(request: ModelServicesRequest): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json", "X-Project-ID": request.projectId };
  if (request.body !== undefined) headers["content-type"] = "application/json";
  return headers;
}

function validateRequest(request: ModelServicesRequest): void {
  if (!request.projectId || !request.path.startsWith("/gw/") || request.path.startsWith("//")) {
    throw failure("invalid_request", "A same-origin owner route and project scope are required");
  }
  const timeout = request.timeoutMs ?? DISCOVERY_TIMEOUT_MS;
  if (!Number.isFinite(timeout) || timeout <= 0) throw failure("invalid_request", "The owner request deadline is invalid");
}

function parseOwnerJson(raw: string): unknown {
  if (raw.length > MAX_OWNER_RESPONSE_CHARS) throw failure("response_too_large", "The owner response exceeded the browser limit");
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw failure("invalid_json", "The owner response was not JSON");
  }
}

function checkResponse(response: ResponseLike): void {
  if (!response.ok || response.status < 200 || response.status >= 300) {
    throw failure("http_error", `The owner request was refused (HTTP ${response.status})`, response.status);
  }
}

interface Deadline {
  signal: AbortSignal;
  interrupted: Promise<never>;
  finish(): void;
  timedOut(): boolean;
}

function startDeadline(request: ModelServicesRequest): Deadline {
  const controller = new AbortController();
  let rejectInterrupted: (reason: ModelServicesError) => void = () => undefined;
  let expired = false;
  const interrupted = new Promise<never>((_resolve, reject) => {
    rejectInterrupted = reject;
  });
  const onAbort = () => {
    controller.abort();
    rejectInterrupted(failure("aborted", "The owner request was cancelled"));
  };
  request.signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    expired = true;
    controller.abort();
    rejectInterrupted(failure("timeout", "The owner request exceeded its time limit"));
  }, request.timeoutMs ?? DISCOVERY_TIMEOUT_MS);
  return {
    signal: controller.signal,
    interrupted,
    timedOut: () => expired,
    finish: () => {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", onAbort);
    },
  };
}

async function fetchWithDeadline(fetcher: ModelServicesFetch, request: ModelServicesRequest): Promise<ModelServicesResponse> {
  validateRequest(request);
  const deadline = startDeadline(request);
  try {
    if (request.signal?.aborted) throw failure("aborted", "The owner request was cancelled");
    const pending = Promise.resolve().then(() =>
      fetcher(request.path, {
        method: request.method,
        headers: requestHeaders(request),
        body: request.body === undefined ? undefined : JSON.stringify(request.body),
        credentials: "same-origin",
        cache: "no-store",
        signal: deadline.signal,
      }),
    );
    const response = await Promise.race([pending, deadline.interrupted]);
    checkResponse(response);
    const raw = await Promise.race([response.text(), deadline.interrupted]);
    return { status: response.status, body: parseOwnerJson(raw) };
  } catch (error) {
    if (error instanceof ModelServicesError) throw error;
    if (deadline.timedOut()) throw failure("timeout", "The owner request exceeded its time limit");
    if (request.signal?.aborted) throw failure("aborted", "The owner request was cancelled");
    throw failure("network_error", "The owner request could not be completed");
  } finally {
    deadline.finish();
  }
}

/** Adapt the existing AppEnv FetchLike without changing Auth/AppEnv. */
export function createFetchModelServicesTransport(fetcher: ModelServicesFetchLike): ModelServicesTransport {
  const boundedFetch = fetcher as ModelServicesFetch;
  return { request: (request) => fetchWithDeadline(boundedFetch, request) };
}
