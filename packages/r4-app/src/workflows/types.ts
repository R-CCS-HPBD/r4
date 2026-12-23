/** Wire and ephemeral view types for the bounded RW-2 workflow client. */

export type JsonRecord = Record<string, unknown>;

export interface WorkflowRef {
  name: string;
  version: string;
}

export interface WorkflowDefinitionStep {
  name: string;
  entrypoint: string;
  dependsOn: readonly string[];
  gate: boolean;
  raw: JsonRecord;
}

export interface WorkflowDefinition {
  ref: WorkflowRef;
  sourceSha256: string;
  description: string;
  parameterSchema: JsonRecord;
  steps: readonly WorkflowDefinitionStep[];
  raw: JsonRecord;
}

/** A caller-owned input bucket and the owner response's exact output pair. */
export interface BucketPair {
  bucket: string;
  outputBucket: string;
  owner: string;
  /** Free experiment label only; never authenticated project ownership. */
  project: string;
  kind: "personal" | "provisioned";
}

export interface WorkflowPlanStep {
  name: string;
  lane: string;
  gate: boolean;
  gpu: boolean;
  gpus: number;
  attemptSeconds: number;
  attempts: number;
  maxWallSeconds: number;
}

export interface WorkflowPlan {
  planId: string;
  digest: string;
  expiresAt: string;
  /** Returned byte-structure-for-byte-structure to UMRS; never recomputed here. */
  signed: JsonRecord;
  ref: WorkflowRef;
  sourceSha256: string;
  steps: readonly WorkflowPlanStep[];
  lane: string;
  partition: string | null;
  account: string | null;
  gpuSteps: number;
  maxWallSeconds: number;
  maxGpuHours: number;
  requiresIntent: boolean;
  grantId: string | null;
  projectId: string;
  userId: string;
  /** Exact signed request inputs used for both confirmation and recommit checks. */
  parameters: JsonRecord;
  inputFiles: readonly string[] | null;
  bucket: string;
  outputBucket: string;
}

export interface WorkflowPlanSubmission {
  parameters: JsonRecord;
  inputFiles?: readonly string[];
}

export type CommitCapability =
  | {
      kind: "commit";
      code: "manual_commit" | "bounded_grant_commit";
      planId: string;
      grantId: string | null;
      userAccount: boolean;
      message: string;
    }
  | {
      kind: "degraded";
      code: "requires_signed_intent" | "ungated_local_lane" | "unsupported_lane";
      action: "use_r4_terminal_for_signing" | "use_sandboxed_owner_lane";
      planId: string;
      userAccount: boolean;
      productionUserHpcAcceptance: "not_claimed";
      message: string;
    };

export const USER_HPC_BROWSER_CAPABILITY = {
  browserSigning: "unavailable",
  unsignedUserAccountCommit: "refused_before_transport",
  fallback: "use_r4_terminal_for_signing",
  boundedGrantPath: "existing_owner_admission_only",
  productionUserHpcAcceptance: "not_claimed",
} as const;

export interface WorkflowCommit {
  executionId: string;
  durableJobId: string;
  workflowName: string;
  workflowVersion: string;
  sourceSha256: string;
  status: string;
  planId: string;
  existingRun: boolean;
  grantId: string | null;
  runSpecId: string | null;
  raw: JsonRecord;
}

export interface WorkflowExecutionStep {
  name: string;
  status: string;
  startedAt: number | null;
  finishedAt: number | null;
  error: unknown;
  progress: number | null;
  raw: JsonRecord;
}

export interface WorkflowExecution {
  executionId: string;
  durableJobId: string;
  workflowName: string;
  workflowVersion: string;
  sourceSha256: string;
  status: string;
  progress: number | null;
  error: unknown;
  params: JsonRecord;
  steps: readonly WorkflowExecutionStep[];
  gates: Readonly<Record<string, JsonRecord>>;
  cancelRequested: boolean;
  raw: JsonRecord;
}

export interface WorkflowResults {
  executionId: string;
  executionStatus: string;
  progress: number | null;
  error: unknown;
  workflowVersion: string;
  sourceSha256: string;
  durableJobId: string;
  steps: Readonly<Record<string, JsonRecord>>;
  final: unknown;
  artifacts: readonly unknown[];
  raw: JsonRecord;
}

export interface OutputProvenance {
  bucket: string;
  key: string;
  executionId: string;
  step: string;
  sourceKind: string;
  sha256State: string;
  sha256: string;
  size: number | null;
  contentType: string | null;
  raw: JsonRecord;
}

export interface PlaybackCandidate {
  bucket?: string | null;
  key?: string | null;
  kind?: string | null;
}

export interface DeclaredOutput {
  step: string;
  bucket: string;
  key: string;
  provenance: OutputProvenance | null;
  playbackCandidates?: readonly PlaybackCandidate[];
}

export interface DeclaredOutputs {
  executionId: string;
  executionStatus: string;
  outputsSource: "run_record" | "provenance";
  outputs: readonly DeclaredOutput[];
}

/** A same-origin owner-mediated GET, never an S3 URL or a fabricated key. */
export interface OutputDownloadReference {
  method: "GET";
  executionId: string;
  step: string;
  bucket: string;
  key: string;
  path: string;
  query: Readonly<{ bucket: string }>;
  url: string;
  sha256: string;
  size: number | null;
}

export interface WorkflowTransportRequest {
  method: "GET" | "POST";
  path: string;
  query?: Readonly<Record<string, string>>;
  headers: Readonly<Record<string, string>>;
  body?: JsonRecord;
  signal?: AbortSignal;
}

export interface WorkflowTransportResponse {
  status: number;
  body: string;
  headers?: Readonly<Record<string, string | undefined>>;
}

export interface WorkflowTransport {
  request(request: WorkflowTransportRequest): Promise<WorkflowTransportResponse>;
}

export interface WorkflowClientOptions {
  transport: WorkflowTransport;
  /** Required snapshot of AuthSession.project; never inferred from a plan or bucket label. */
  projectId: string;
  /** Required snapshot of AuthSession.user, also used to validate owner bucket rows. */
  principal: string;
}

export interface PlanRunOptions {
  /** Fresh uploaded-step runs require a non-empty string `bucket`. */
  parameters?: JsonRecord;
  inputFiles?: readonly string[];
}

export type WorkflowAction =
  | "describe"
  | "list-buckets"
  | "create-bucket"
  | "plan"
  | "commit"
  | "recommit"
  | "status"
  | "approve"
  | "results"
  | "outputs"
  | "download"
  | "direct-trigger"
  | "retry"
  | "resume"
  | "replay"
  | "events"
  | "browser-signing"
  | "cancel";

export interface GateDecisionOptions {
  approved: boolean;
  comment?: string;
}

export interface WorkflowRequestOptions {
  signal?: AbortSignal;
  /** Explicit per-owner-request wall deadline; unset means no hidden timeout. */
  requestTimeoutMs?: number;
}

export interface PollOptions extends WorkflowRequestOptions {
  /** Hard request bound; defaults to 30. There is no error retry loop. */
  maxPolls?: number;
  intervalMs?: number;
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  /** Stop on any review gate, or only the named gate, reaching waiting_approval. */
  stopOnReviewGate?: boolean | string;
  onUpdate?: (execution: WorkflowExecution) => void;
}

export class WorkflowClientError extends Error {
  readonly code: string;
  readonly action: string | null;

  constructor(code: string, message: string, action: string | null = null) {
    super(message);
    this.name = "WorkflowClientError";
    this.code = code;
    this.action = action;
  }
}

/** Exact non-2xx owner detail, untruncated, plus its typed platform code. */
export class WorkflowOwnerRefusal extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly detail: unknown;
  readonly body: string;
  readonly responseBody: unknown;

  constructor(input: {
    status: number;
    code: string | null;
    detail: unknown;
    body: string;
    responseBody: unknown;
    message: string;
  }) {
    super(input.message);
    this.name = "WorkflowOwnerRefusal";
    this.status = input.status;
    this.code = input.code;
    this.detail = input.detail;
    this.body = input.body;
    this.responseBody = input.responseBody;
  }
}

export class WorkflowPollLimit extends WorkflowClientError {
  readonly lastExecution: WorkflowExecution;

  constructor(lastExecution: WorkflowExecution, maxPolls: number) {
    super(
      "poll_limit",
      `Execution ${lastExecution.executionId} is still ${lastExecution.status} after ${maxPolls} status reads`,
    );
    this.name = "WorkflowPollLimit";
    this.lastExecution = lastExecution;
  }
}
