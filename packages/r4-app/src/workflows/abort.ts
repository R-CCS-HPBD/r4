import type { WorkflowRequestOptions } from "./types";
import { WorkflowClientError } from "./types";

export function workflowAbortReason(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException("The workflow operation was aborted", "AbortError");
}

export function throwIfWorkflowAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw workflowAbortReason(signal);
}

export function validateRequestTimeout(milliseconds: number | undefined): void {
  if (milliseconds === undefined) return;
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) {
    throw new WorkflowClientError("invalid_request_timeout", "requestTimeoutMs must be a positive finite number");
  }
}

function requestTimeoutError(milliseconds: number): WorkflowClientError {
  return new WorkflowClientError(
    "request_timeout",
    `The workflow owner request exceeded ${milliseconds} ms; no automatic retry was attempted`,
    "retry_status_or_poll_again",
  );
}

/** Start one cooperative operation and settle on caller abort or its explicit wall deadline. */
export async function runWorkflowAbortable<T>(
  start: (signal?: AbortSignal) => Promise<T>,
  options: WorkflowRequestOptions = {},
): Promise<T> {
  validateRequestTimeout(options.requestTimeoutMs);
  throwIfWorkflowAborted(options.signal);
  const timeout = options.requestTimeoutMs;
  const controller = timeout === undefined ? null : new AbortController();
  const signal = controller?.signal ?? options.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      const reason = workflowAbortReason(options.signal);
      controller?.abort(reason);
      reject(reason);
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (timeout !== undefined) {
      timer = setTimeout(() => {
        const error = requestTimeoutError(timeout);
        controller?.abort(error);
        reject(error);
      }, timeout);
    }
  });
  try {
    const operation = Promise.resolve().then(() => start(signal));
    return (await Promise.race([operation, interrupted])) as T;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort !== undefined) options.signal?.removeEventListener("abort", onAbort);
  }
}
