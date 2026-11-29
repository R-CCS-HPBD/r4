import { canonicalWorkflowJson } from "./canonical-json";
import type { WorkflowTransport, WorkflowTransportRequest, WorkflowTransportResponse } from "./types";

async function fetchOwnerResponse(fetcher: typeof fetch, request: WorkflowTransportRequest): Promise<WorkflowTransportResponse> {
  const query = new URLSearchParams(request.query ?? {}).toString();
  const response = await fetcher(`${request.path}${query ? `?${query}` : ""}`, {
    method: request.method,
    headers: request.headers,
    body: request.body === undefined ? undefined : canonicalWorkflowJson(request.body),
    credentials: "same-origin",
    cache: "no-store",
    signal: request.signal,
  });
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  return { status: response.status, body: await response.text(), headers };
}

/** Browser fetch adapter: cookies/project header only, no token or storage. */
export function createFetchWorkflowTransport(fetcher: typeof fetch): WorkflowTransport {
  return { request: (request) => fetchOwnerResponse(fetcher, request) };
}
