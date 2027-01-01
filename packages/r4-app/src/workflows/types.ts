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

/** One workflow the caller may run, as the list route answers it. */
export interface WorkflowListRow {
  name: string;
  /** The version a run uses unless another is chosen. */
  version: string;
  /** Every registered version, highest first; always holds `version`. */
  versions: readonly string[];
  description: string;
  /** Another user's workflow that is shared with the caller. */
  shared: boolean;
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

export interface WorkflowErrorLog {
  timestamp: string;
  level: string;
  source: string;
  message: string;
  /** Unmodified wire row, including fields unknown to this client. */
  raw: JsonRecord;
}

export interface WorkflowExecutionErrors {
  executionId: string;
  errorLogs: readonly WorkflowErrorLog[];
  count: number;
  /** Unmodified wire response, including the complete execution record. */
  raw: JsonRecord;
}

export interface WorkflowLog {
  timestamp: string;
  level: string;
  source: string;
  message: string;
  /** Unmodified wire row, including fields unknown to this client. */
  raw: JsonRecord;
}

export interface WorkflowExecutionLogs {
  executionId: string;
  logs: readonly WorkflowLog[];
  count: number;
  /** Unmodified wire response, including the complete execution record. */
  raw: JsonRecord;
}

/** One row from the execution-history list, not the richer status read. */
export interface WorkflowExecutionListRow {
  executionId: string;
  workflowName: string;
  workflowVersion: string | null;
  userId: string;
  status: string;
  progress: number;
  submittedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  stepsDone: number;
  stepsTotal: number;
  durableJobId: string | null;
  raw: JsonRecord;
}

export interface WorkflowExecutionPage {
  executions: readonly WorkflowExecutionListRow[];
  /** Opaque owner cursor; pass it back unchanged and never fetch implicitly. */
  nextCursor: string | null;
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
  /** Native ADR-128 result manifest; null when the owner has no /manifest route. */
  manifest: JsonRecord | null;
  /** Typed native outputs; null alongside the raw manifest on the legacy fallback. */
  nativeManifest: NativeResultManifest | null;
  raw: JsonRecord;
}

export interface NativeManifestChecksum {
  value: string;
  state: string;
  algorithm: string;
}

export interface NativeManifestOutput {
  /** Null only for the pre-typed web fixture's omitted step; native protocol rows supply it. */
  step: string | null;
  bucket: string;
  key: string;
  role: string | null;
  partial: boolean | null;
  storage: string | null;
  version: string | null;
  etag: string | null;
  mediaType: string | null;
  sizeBytes: number | null;
  checksum: NativeManifestChecksum | null;
  playbackCandidates: readonly PlaybackCandidate[];
  raw: JsonRecord;
}

export interface NativeResultManifest extends JsonRecord {
  schemaVersion: 1 | "1.0";
  executionId: string;
  /** Opaque cursor for another native manifest page; null when complete. */
  nextCursor: string | null;
  outputs: readonly NativeManifestOutput[];
  /** Wire metadata and outputs; multi-page results aggregate outputs and clear the cursor. */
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

export interface WorkflowExecutionListOptions extends WorkflowRequestOptions {
  /** Admin-only owner filter; UMRS remains responsible for enforcing it. */
  userId?: string;
  status?: string;
  /** UMRS accepts integers from 1 through 500. */
  limit?: number;
  /** Opaque nextCursor returned by an earlier page. */
  cursor?: string;
}

export interface WorkflowExecutionErrorsOptions extends WorkflowRequestOptions {
  /** Positive integer passed to UMRS; omitted uses its bounded server default. */
  tail?: number;
}

export interface WorkflowExecutionLogsOptions extends WorkflowRequestOptions {
  /** Positive integer passed to UMRS; omitted uses its bounded server default. */
  tail?: number;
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
      `Run ${lastExecution.executionId} is still ${lastExecution.status} after ${maxPolls} checks. Open the run again to keep watching it.`,
    );
    this.name = "WorkflowPollLimit";
    this.lastExecution = lastExecution;
  }
}
