import { runWorkflowAbortable, throwIfWorkflowAborted, workflowAbortReason, validateRequestTimeout } from "./abort";
import type { PollOptions, WorkflowExecution, WorkflowRequestOptions } from "./types";
import { WorkflowClientError, WorkflowPollLimit } from "./types";

const TERMINAL = new Set(["succeeded", "completed", "failed", "cancelled", "canceled"]);

export function isTerminalExecution(execution: Pick<WorkflowExecution, "status">): boolean {
  return TERMINAL.has(execution.status.toLowerCase());
}

export function waitingReviewSteps(execution: WorkflowExecution): string[] {
  return execution.steps.filter((step) => step.status.toLowerCase() === "waiting_approval").map((step) => step.name);
}

function shouldStop(execution: WorkflowExecution, reviewGate: boolean | string | undefined): boolean {
  if (isTerminalExecution(execution)) return true;
  if (reviewGate === undefined || reviewGate === false) return false;
  const waiting = waitingReviewSteps(execution);
  return typeof reviewGate === "string" ? waiting.includes(reviewGate) : waiting.length > 0;
}

function pollBound(value: number | undefined, fallback: number, label: string): number {
  const bound = value ?? fallback;
  if (!Number.isInteger(bound) || bound <= 0) throw new WorkflowClientError("invalid_poll_bound", `${label} must be a positive integer`);
  return bound;
}

function defaultSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  throwIfWorkflowAborted(signal);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(workflowAbortReason(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function pollConfig(options: PollOptions) {
  const maxPolls = pollBound(options.maxPolls, 30, "maxPolls");
  const intervalMs = options.intervalMs ?? 2_000;
  if (!Number.isFinite(intervalMs) || intervalMs < 0) {
    throw new WorkflowClientError("invalid_poll_bound", "intervalMs must be a non-negative finite number");
  }
  validateRequestTimeout(options.requestTimeoutMs);
  const sleep = options.sleep ?? defaultSleep;
  return { maxPolls, intervalMs, sleep };
}

function readWithDeadline(
  readStatus: (options: WorkflowRequestOptions) => Promise<WorkflowExecution>,
  options: PollOptions,
): Promise<WorkflowExecution> {
  return runWorkflowAbortable((signal) => readStatus({ signal }), options);
}

/** Bounded authoritative status reads; no retries, execution inference or background handle. */
export async function pollWorkflowExecution(
  readStatus: (options: WorkflowRequestOptions) => Promise<WorkflowExecution>,
  options: PollOptions = {},
): Promise<WorkflowExecution> {
  const config = pollConfig(options);
  throwIfWorkflowAborted(options.signal);
  let latest = await readWithDeadline(readStatus, options);
  for (let poll = 1; ; poll++) {
    throwIfWorkflowAborted(options.signal);
    options.onUpdate?.(latest);
    throwIfWorkflowAborted(options.signal);
    if (shouldStop(latest, options.stopOnReviewGate)) return latest;
    if (poll >= config.maxPolls) break;
    await runWorkflowAbortable((signal) => config.sleep(config.intervalMs, signal), { signal: options.signal });
    latest = await readWithDeadline(readStatus, options);
  }
  throw new WorkflowPollLimit(latest, config.maxPolls);
}
