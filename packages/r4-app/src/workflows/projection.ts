import { authoritativePlan, copyWorkflowData } from "./authority";
import { commitCapability } from "./capability";
import { workflowRefLabel } from "./parse";
import { isTerminalExecution, waitingReviewSteps } from "./polling";
import type {
  CommitCapability,
  DeclaredOutputs,
  OutputDownloadReference,
  WorkflowExecution,
  WorkflowExecutionStep,
  WorkflowPlan,
  WorkflowResults,
} from "./types";

export interface PlanProjection {
  planId: string;
  digest: string;
  expiresAt: string;
  ref: string;
  sourceSha256: string;
  projectId: string;
  userId: string;
  parameters: WorkflowPlan["parameters"];
  inputFiles: WorkflowPlan["inputFiles"];
  bucket: string;
  outputBucket: string;
  lane: string;
  partition: string | null;
  account: string | null;
  gpuSteps: number;
  maxWallSeconds: number;
  maxGpuHours: number;
  steps: readonly {
    name: string;
    lane: string;
    gate: boolean;
    gpu: boolean;
    gpus: number;
    attemptSeconds: number;
    attempts: number;
    maxWallSeconds: number;
  }[];
  capability: CommitCapability;
}

export type ReviewGateProjection =
  | { state: "waiting"; step: string; canDecide: true }
  | { state: "approved" | "rejected"; step: string; canDecide: false; approver: string | null; comment: string | null }
  | { state: "not_waiting" | "not_present"; step: string; canDecide: false };

export interface ExecutionProjection {
  executionId: string;
  durableJobId: string;
  workflowName: string;
  workflowVersion: string;
  sourceSha256: string;
  status: string;
  statusIsTerminal: boolean;
  progress: number | null;
  error: unknown;
  steps: readonly WorkflowExecutionStep[];
  reviewGate: ReviewGateProjection;
  cancelRequested: boolean;
}

export interface ResultsProjection {
  executionId: string;
  executionStatus: string;
  workflowVersion: string;
  sourceSha256: string;
  steps: WorkflowResults["steps"];
  final: unknown;
  declaredOutputs: DeclaredOutputs | null;
  downloads: readonly OutputDownloadReference[];
}

export function projectPlan(plan: WorkflowPlan): PlanProjection {
  const capability = commitCapability(plan);
  const authority = authoritativePlan(plan);
  return {
    planId: authority.planId,
    digest: authority.digest,
    expiresAt: authority.expiresAt,
    ref: workflowRefLabel(authority.ref),
    sourceSha256: authority.sourceSha256,
    projectId: authority.projectId,
    userId: authority.userId,
    parameters: copyWorkflowData(authority.parameters),
    inputFiles: copyWorkflowData(authority.inputFiles),
    bucket: authority.bucket,
    outputBucket: authority.outputBucket,
    lane: authority.lane,
    partition: authority.partition,
    account: authority.account,
    gpuSteps: authority.gpuSteps,
    maxWallSeconds: authority.maxWallSeconds,
    maxGpuHours: authority.maxGpuHours,
    steps: authority.steps.map((step) => ({
      name: step.name,
      lane: step.lane,
      gate: step.gate,
      gpu: step.gpu,
      gpus: step.gpus,
      attemptSeconds: step.attemptSeconds,
      attempts: step.attempts,
      maxWallSeconds: step.maxWallSeconds,
    })),
    capability,
  };
}

function gateRecord(execution: WorkflowExecution, step: string) {
  return execution.gates[step];
}

function decidedReviewGate(step: string, execution: WorkflowExecution): ReviewGateProjection | null {
  const decision = gateRecord(execution, step);
  if (!decision || typeof decision.approved !== "boolean") return null;
  return {
    state: decision.approved ? "approved" : "rejected",
    step,
    canDecide: false,
    approver: typeof decision.approver === "string" ? decision.approver : null,
    comment: typeof decision.comment === "string" ? decision.comment : null,
  };
}

/** The recorded decision/waiting state only; never a client-side gate transition. */
export function projectReviewGate(execution: WorkflowExecution, requestedStep = "review"): ReviewGateProjection {
  const waiting = waitingReviewSteps(execution);
  const step = waiting.includes(requestedStep) ? requestedStep : (waiting[0] ?? requestedStep);
  if (waiting.includes(step)) return { state: "waiting", step, canDecide: true };
  const decided = decidedReviewGate(step, execution);
  if (decided) return decided;
  if (execution.steps.some((candidate) => candidate.name === step)) {
    return { state: "not_waiting", step, canDecide: false };
  }
  return { state: "not_present", step, canDecide: false };
}

export function projectExecution(execution: WorkflowExecution, reviewStep = "review"): ExecutionProjection {
  return {
    executionId: execution.executionId,
    durableJobId: execution.durableJobId,
    workflowName: execution.workflowName,
    workflowVersion: execution.workflowVersion,
    sourceSha256: execution.sourceSha256,
    status: execution.status,
    statusIsTerminal: isTerminalExecution(execution),
    progress: execution.progress,
    error: execution.error,
    steps: execution.steps,
    reviewGate: projectReviewGate(execution, reviewStep),
    cancelRequested: execution.cancelRequested,
  };
}

/** One ephemeral render model; no caching, persistence or output synthesis. */
export function projectResults(
  results: WorkflowResults,
  declared: DeclaredOutputs | null = null,
  downloads: readonly OutputDownloadReference[] = [],
): ResultsProjection {
  return {
    executionId: results.executionId,
    executionStatus: results.executionStatus,
    workflowVersion: results.workflowVersion,
    sourceSha256: results.sourceSha256,
    steps: results.steps,
    final: results.final,
    declaredOutputs: declared,
    downloads,
  };
}
