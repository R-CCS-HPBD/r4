import { copyWorkflowData, registerPlanAuthority } from "./authority";
import { canonicalWorkflowJson, parseOwnerJson, sameWorkflowJson } from "./canonical-json";
import type {
  BucketPair,
  DeclaredOutput,
  DeclaredOutputs,
  JsonRecord,
  NativeManifestChecksum,
  NativeManifestOutput,
  NativeResultManifest,
  OutputProvenance,
  PlaybackCandidate,
  WorkflowCommit,
  WorkflowDefinition,
  WorkflowExecution,
  WorkflowErrorLog,
  WorkflowExecutionErrors,
  WorkflowExecutionListRow,
  WorkflowExecutionLogs,
  WorkflowExecutionPage,
  WorkflowExecutionStep,
  WorkflowListRow,
  WorkflowLog,
  WorkflowPlan,
  WorkflowPlanStep,
  WorkflowPlanSubmission,
  WorkflowRef,
  WorkflowResults,
} from "./types";
import { WorkflowClientError } from "./types";

const SHA256 = /^[0-9a-f]{64}$/;
const GRANT_ID = /^[0-9a-f]{32}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
const SIGNED_PLAN_FIELDS = [
  "project_id",
  "user_id",
  "workflow_name",
  "version",
  "source_sha256",
  "parameters",
  "input_files",
  "lane",
  "partition",
  "account",
  "gpu_steps",
  "max_wall_seconds",
  "max_gpu_hours",
  "expires_at",
] as const;
const DUPLICATED_SIGNED_FIELDS = [
  "workflow_name",
  "version",
  "source_sha256",
  "lane",
  "partition",
  "account",
  "gpu_steps",
  "max_wall_seconds",
  "max_gpu_hours",
  "expires_at",
] as const;

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function planBindingMismatch(message: string): never {
  throw new WorkflowClientError("plan_binding_mismatch", message);
}

export { canonicalWorkflowJson, sameWorkflowJson };

export function hasExactSignedPlanFields(signed: JsonRecord): boolean {
  const keys = Object.keys(signed);
  return (
    keys.length === SIGNED_PLAN_FIELDS.length &&
    SIGNED_PLAN_FIELDS.every((key) => Object.prototype.hasOwnProperty.call(signed, key))
  );
}

function invalid(message: string): never {
  throw new WorkflowClientError("invalid_owner_response", message);
}

function record(value: unknown, label: string): JsonRecord {
  if (!isRecord(value)) invalid(`${label} must be an object`);
  return value;
}

function optionalRecord(value: unknown): JsonRecord {
  return isRecord(value) ? value : {};
}

function text(row: JsonRecord, key: string, label = key): string {
  const value = row[key];
  if (typeof value !== "string" || value.length === 0) invalid(`${label} must be a non-empty string`);
  return value;
}

function optionalText(row: JsonRecord, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function optionalPlacementText(row: JsonRecord, key: string): string | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") invalid(`${key} must be a string or null`);
  return value;
}

function textOrEmpty(row: JsonRecord, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nullableText(row: JsonRecord, key: string): string | null {
  return row[key] === null ? null : text(row, key);
}

function nullableNumber(value: unknown, label: string): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) invalid(`${label} must be a finite number or null`);
  return value;
}

function numberField(row: JsonRecord, key: string): number {
  const value = numberOrNull(row[key]);
  if (value === null) invalid(`${key} must be a finite number`);
  return value;
}

function booleanField(row: JsonRecord, key: string): boolean {
  const value = row[key];
  if (typeof value !== "boolean") invalid(`${key} must be a boolean`);
  return value;
}

function optionalBoolean(row: JsonRecord, key: string): boolean | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "boolean") invalid(`${key} must be a boolean or null`);
  return value;
}

function stringList(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function checkedSha(value: string, label: string): string {
  if (!SHA256.test(value)) invalid(`${label} must be a SHA-256 digest`);
  return value;
}

export function parseJsonBody(body: string): unknown {
  return parseOwnerJson(body);
}

export function parseImmutableRef(input: string): WorkflowRef {
  const value = input.trim();
  const cut = value.lastIndexOf("@");
  if (cut <= 0 || cut === value.length - 1) {
    throw new WorkflowClientError(
      "immutable_version_required",
      "Type the workflow as name@version, for example fit@1.0.0.",
    );
  }
  const name = value.slice(0, cut).trim();
  const version = value.slice(cut + 1).trim();
  if (!name || /\s/.test(version)) {
    throw new WorkflowClientError("invalid_workflow_ref", `Invalid immutable workflow reference: ${input}`);
  }
  if (!SEMVER.test(version)) {
    throw new WorkflowClientError("invalid_workflow_version", `Workflow version must be SemVer: ${version}`);
  }
  return { name, version };
}

export function workflowRefLabel(ref: WorkflowRef): string {
  return `${ref.name}@${ref.version}`;
}

function listedVersions(row: JsonRecord): readonly string[] {
  const versions = stringList(row.versions).filter((version) => SEMVER.test(version));
  const chosen = optionalText(row, "version");
  if (chosen === null || !SEMVER.test(chosen)) return versions;
  return versions.includes(chosen) ? versions : [chosen, ...versions];
}

function parseWorkflowListRow(item: unknown): WorkflowListRow | null {
  if (!isRecord(item)) return null;
  const name = optionalText(item, "name");
  const versions = listedVersions(item);
  const chosen = optionalText(item, "version");
  if (name === null || versions.length === 0) return null;
  return {
    name,
    version: chosen !== null && versions.includes(chosen) ? chosen : versions[0]!,
    versions,
    description: textOrEmpty(item, "description"),
    shared: item.shared === true,
  };
}

/** Rows a run can be started from: a name and at least one name@version. One row per name. */
export function parseWorkflowList(body: unknown): WorkflowListRow[] {
  const row = record(body, "workflow list response");
  if (!Array.isArray(row.workflows)) invalid("workflow list response must hold a workflows array");
  const byName = new Map<string, WorkflowListRow>();
  for (const item of row.workflows) {
    const parsed = parseWorkflowListRow(item);
    if (parsed !== null && !byName.has(parsed.name)) byName.set(parsed.name, parsed);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function parseDefinition(body: unknown, requested: WorkflowRef): WorkflowDefinition {
  const row = record(body, "workflow describe response");
  const name = text(row, "workflow_name", "described workflow_name");
  const version = text(row, "version", "described version");
  if (name !== requested.name || version !== requested.version) {
    throw new WorkflowClientError(
      "definition_binding_mismatch",
      `Describe answered ${name}@${version}, not ${workflowRefLabel(requested)}`,
    );
  }
  const rawSteps = row.steps === undefined ? [] : row.steps;
  if (!Array.isArray(rawSteps)) invalid("described steps must be an array");
  const steps = rawSteps.map((item, index) => {
    const step = record(item, `described steps[${index}]`);
    return {
      name: text(step, "name", `described steps[${index}].name`),
      entrypoint: textOrEmpty(step, "entrypoint"),
      dependsOn: stringList(step.depends_on),
      gate: step.gate === true,
      raw: step,
    };
  });
  return {
    ref: requested,
    sourceSha256: checkedSha(text(row, "source_sha256"), "described source_sha256"),
    description: textOrEmpty(row, "description"),
    parameterSchema: optionalRecord(row.parameter_schema),
    steps,
    raw: row,
  };
}

function parseOwnedBucket(item: unknown, principal: string): BucketPair | null {
  const row = record(item, "bucket row");
  const kind = text(row, "kind", "bucket kind");
  if (kind === "shared") return null;
  if (kind !== "personal" && kind !== "provisioned") invalid(`Unsupported owned bucket kind: ${kind}`);
  const bucket = text(row, "bucket", "bucket name");
  const outputBucket = text(row, "output_bucket", "output_bucket");
  const owner = text(row, "owner", "bucket owner");
  const project = textOrEmpty(row, "project");
  if (owner !== principal) invalid("Bucket list contained a row outside the verified caller");
  if (outputBucket !== `${bucket}-output`) invalid(`Bucket ${bucket} has an invalid output pair`);
  return { bucket, outputBucket, owner, project, kind };
}

export function parseOwnedBuckets(body: unknown, principal: string): BucketPair[] {
  const row = record(body, "bucket list response");
  if (!Array.isArray(row.buckets)) invalid("bucket list response has no buckets array");
  const pairs = row.buckets.flatMap((item) => {
    const pair = parseOwnedBucket(item, principal);
    return pair === null ? [] : [pair];
  });
  if (new Set(pairs.map((pair) => pair.bucket)).size !== pairs.length) invalid("Duplicate bucket row");
  return pairs;
}

export function selectOwnedBucket(body: unknown, bucket: string, principal: string): BucketPair {
  const pair = parseOwnedBuckets(body, principal).find((candidate) => candidate.bucket === bucket);
  if (!pair) {
    throw new WorkflowClientError(
      "bucket_not_owned",
      `Choose one of your personal or provisioned buckets from GET /gw/buckets: ${bucket}`,
    );
  }
  return pair;
}

export function parseCreatedBucket(body: unknown, principal: string): BucketPair {
  const pair = parseOwnedBucket(body, principal);
  if (!pair || pair.kind !== "personal") invalid("Create bucket did not return the caller's personal pair");
  return pair;
}

function parsePlanSteps(value: unknown): readonly WorkflowPlanStep[] {
  if (!Array.isArray(value)) invalid("plan steps must be an array");
  return value.map((item, index) => {
    const row = record(item, `plan steps[${index}]`);
    return {
      name: text(row, "name"),
      lane: text(row, "lane"),
      gate: booleanField(row, "gate"),
      gpu: booleanField(row, "gpu"),
      gpus: numberField(row, "gpus"),
      attemptSeconds: numberField(row, "attempt_seconds"),
      attempts: numberField(row, "attempts"),
      maxWallSeconds: numberField(row, "max_wall_seconds"),
    };
  });
}

function expectedSignedInputs(submission: WorkflowPlanSubmission): { parameters: JsonRecord; inputFiles: unknown } {
  const effective = { ...submission.parameters };
  if (submission.inputFiles !== undefined) effective.input_files = [...submission.inputFiles];
  const inputFiles = effective.input_files ?? null;
  delete effective.project_id;
  delete effective.input_files;
  return { parameters: effective, inputFiles };
}

function duplicatedSignedFieldsMatch(row: JsonRecord, signed: JsonRecord): boolean {
  return DUPLICATED_SIGNED_FIELDS.every((field) => sameWorkflowJson(row[field], signed[field]));
}

function signedInputFiles(signed: JsonRecord): readonly string[] | null {
  const value = signed.input_files;
  if (value === null) return null;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    return planBindingMismatch("Signed input_files must be null or an ordered string array");
  }
  return value;
}

function checkPlanBinding(
  row: JsonRecord,
  signed: JsonRecord,
  definition: WorkflowDefinition,
  pair: BucketPair,
  submission: WorkflowPlanSubmission,
): void {
  if (!hasExactSignedPlanFields(signed)) {
    planBindingMismatch("The signed plan has unknown or missing fields that cannot be reviewed exactly");
  }
  if (!isRecord(signed.parameters)) planBindingMismatch("Signed parameters must be an object");
  const expected = expectedSignedInputs(submission);
  const binding = [
    signed.workflow_name === definition.ref.name,
    signed.version === definition.ref.version,
    signed.source_sha256 === definition.sourceSha256,
    signed.parameters.bucket === pair.bucket,
    sameWorkflowJson(signed.parameters, expected.parameters),
    sameWorkflowJson(signed.input_files, expected.inputFiles),
    duplicatedSignedFieldsMatch(row, signed),
  ];
  if (binding.includes(false)) {
    planBindingMismatch("The signed plan differs from the submitted inputs or its displayed execution placement");
  }
}

export function parsePlan(
  body: unknown,
  definition: WorkflowDefinition,
  pair: BucketPair,
  principal: string,
  projectId: string,
  submission: WorkflowPlanSubmission,
): WorkflowPlan {
  const row = record(body, "workflow plan response");
  if (optionalText(row, "execution_id") !== null) invalid("A plan response unexpectedly created an execution");
  const signed = record(row.signed, "signed plan");
  checkPlanBinding(row, signed, definition, pair, submission);
  if (signed.user_id !== principal || signed.project_id !== projectId) {
    throw new WorkflowClientError("plan_binding_mismatch", "The signed plan names another principal or project");
  }
  const digest = checkedSha(text(row, "digest"), "plan digest");
  const planId = text(row, "plan_id");
  if (planId !== `plan-${digest.slice(0, 24)}`) invalid("plan_id does not match its digest");
  const grantId = optionalText(row, "grant_id");
  if (grantId !== null && !GRANT_ID.test(grantId)) invalid("grant_id is malformed");
  return registerPlanAuthority({
    planId,
    digest,
    expiresAt: text(row, "expires_at"),
    signed,
    ref: definition.ref,
    sourceSha256: definition.sourceSha256,
    steps: parsePlanSteps(row.steps),
    lane: text(row, "lane"),
    partition: optionalPlacementText(row, "partition"),
    account: optionalPlacementText(row, "account"),
    gpuSteps: numberField(row, "gpu_steps"),
    maxWallSeconds: numberField(row, "max_wall_seconds"),
    maxGpuHours: numberField(row, "max_gpu_hours"),
    requiresIntent: booleanField(row, "requires_intent"),
    grantId,
    projectId,
    userId: principal,
    parameters: copyWorkflowData(signed.parameters as JsonRecord),
    inputFiles: copyWorkflowData(signedInputFiles(signed)),
    bucket: pair.bucket,
    outputBucket: pair.outputBucket,
  });
}

export function parseCommit(body: unknown, plan: WorkflowPlan): WorkflowCommit {
  const row = record(body, "workflow commit response");
  const workflowVersion = text(row, "workflow_version", "committed workflow_version");
  const sourceSha256 = checkedSha(text(row, "source_sha256"), "committed source_sha256");
  if (
    text(row, "workflow_name") !== plan.ref.name ||
    workflowVersion !== plan.ref.version ||
    sourceSha256 !== plan.sourceSha256 ||
    text(row, "plan_id") !== plan.planId
  ) {
    throw new WorkflowClientError("commit_binding_mismatch", "Commit did not return the execution for the approved plan");
  }
  return {
    executionId: text(row, "execution_id"),
    durableJobId: text(row, "durable_job_id"),
    workflowName: text(row, "workflow_name"),
    workflowVersion,
    sourceSha256,
    status: text(row, "status"),
    planId: plan.planId,
    existingRun: row.existing_run === true,
    grantId: optionalText(row, "grant_id"),
    runSpecId: optionalText(row, "run_spec_id"),
    raw: row,
  };
}

function executionSteps(execution: JsonRecord): readonly WorkflowExecutionStep[] {
  const resultSteps = isRecord(execution.results) && isRecord(execution.results.steps) ? execution.results.steps : null;
  const source = execution.steps ?? resultSteps ?? [];
  if (Array.isArray(source)) {
    return source.map((item, index) => parseExecutionStep(record(item, `execution steps[${index}]`), ""));
  }
  if (!isRecord(source)) invalid("execution steps must be an array or object");
  return Object.entries(source).map(([name, item]) => parseExecutionStep(record(item, `execution step ${name}`), name));
}

function parseExecutionStep(row: JsonRecord, fallbackName: string): WorkflowExecutionStep {
  const name = optionalText(row, "name") ?? fallbackName;
  if (!name) invalid("execution step has no name");
  return {
    name,
    status: text(row, "status", `status of execution step ${name}`),
    startedAt: numberOrNull(row.started_at),
    finishedAt: numberOrNull(row.finished_at),
    error: row.error ?? null,
    progress: numberOrNull(row.progress),
    raw: row,
  };
}

function executionGates(value: unknown): Readonly<Record<string, JsonRecord>> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, JsonRecord] => isRecord(entry[1])));
}

export function parseExecution(body: unknown, expectedId: string): WorkflowExecution {
  const wrapper = record(body, "execution status response");
  const row = record(wrapper.execution, "execution");
  if (text(row, "execution_id") !== expectedId) invalid("Execution response id differs from the requested id");
  return {
    executionId: expectedId,
    durableJobId: text(row, "durable_job_id"),
    workflowName: textOrEmpty(row, "workflow_name"),
    workflowVersion: textOrEmpty(row, "workflow_version"),
    sourceSha256: textOrEmpty(row, "source_sha256"),
    status: text(row, "status", "execution status"),
    progress: numberOrNull(row.progress),
    error: row.error ?? null,
    params: optionalRecord(row.params),
    steps: executionSteps(row),
    gates: executionGates(row.gates),
    cancelRequested: row.cancel_requested === true,
    raw: row,
  };
}

function parseErrorLog(value: unknown, index: number): WorkflowErrorLog {
  const row = record(value, `error_logs[${index}]`);
  return {
    timestamp: text(row, "timestamp", `error_logs[${index}].timestamp`),
    level: text(row, "level", `error_logs[${index}].level`),
    source: text(row, "source", `error_logs[${index}].source`),
    message: text(row, "message", `error_logs[${index}].message`),
    raw: row,
  };
}

export function parseExecutionErrors(body: unknown, expectedId: string): WorkflowExecutionErrors {
  const row = record(body, "execution errors response");
  const execution = record(row.execution, "execution");
  if (text(execution, "execution_id") !== expectedId) invalid("Execution errors response id differs from the requested id");
  if (!Array.isArray(row.error_logs)) invalid("execution errors response has no error_logs array");
  const errorLogs = row.error_logs.map(parseErrorLog);
  const count = numberField(row, "count");
  if (count !== errorLogs.length) invalid("Execution errors count differs from the error_logs length");
  return { executionId: expectedId, errorLogs, count, raw: row };
}

function parseLog(value: unknown, index: number): WorkflowLog {
  const row = record(value, `logs[${index}]`);
  return {
    timestamp: text(row, "timestamp", `logs[${index}].timestamp`),
    level: text(row, "level", `logs[${index}].level`),
    source: text(row, "source", `logs[${index}].source`),
    message: text(row, "message", `logs[${index}].message`),
    raw: row,
  };
}

export function parseExecutionLogs(body: unknown, expectedId: string): WorkflowExecutionLogs {
  const row = record(body, "execution logs response");
  const execution = record(row.execution, "execution");
  if (text(execution, "execution_id") !== expectedId) invalid("Execution logs response id differs from the requested id");
  if (!Array.isArray(row.logs)) invalid("execution logs response has no logs array");
  const logs = row.logs.map(parseLog);
  const count = numberField(row, "count");
  if (count !== logs.length) invalid("Execution logs count differs from the logs length");
  return { executionId: expectedId, logs, count, raw: row };
}

function parseExecutionListRow(value: unknown, index: number): WorkflowExecutionListRow {
  const row = record(value, `executions[${index}]`);
  return {
    executionId: text(row, "execution_id"),
    workflowName: text(row, "workflow_name"),
    workflowVersion: nullableText(row, "workflow_version"),
    userId: text(row, "user_id"),
    status: text(row, "status"),
    progress: numberField(row, "progress"),
    submittedAt: numberField(row, "submitted_at"),
    startedAt: nullableNumber(row.started_at, "started_at"),
    finishedAt: nullableNumber(row.finished_at, "finished_at"),
    error: nullableText(row, "error"),
    stepsDone: numberField(row, "steps_done"),
    stepsTotal: numberField(row, "steps_total"),
    durableJobId: nullableText(row, "durable_job_id"),
    raw: row,
  };
}

export function parseExecutionPage(body: unknown): WorkflowExecutionPage {
  const row = record(body, "execution list response");
  if (!Array.isArray(row.executions)) invalid("execution list response executions must be an array");
  return {
    executions: row.executions.map(parseExecutionListRow),
    nextCursor: nullableText(row, "next_cursor"),
    raw: row,
  };
}

export function parseResultManifest(body: unknown, expectedId: string): NativeResultManifest {
  const manifest = record(body, "result manifest");
  // Native schema 1 is numeric; accept the legacy string spelling as well.
  if (manifest.schema_version !== 1 && manifest.schema_version !== "1.0") {
    invalid("Unsupported workflow result manifest schema_version");
  }
  if (text(manifest, "execution_id") !== expectedId) invalid("Result manifest id differs from the requested id");
  if (!Array.isArray(manifest.outputs)) invalid("result manifest outputs must be an array");
  const nextCursor = manifest.next_cursor === undefined || manifest.next_cursor === null
    ? null
    : text(manifest, "next_cursor");
  return {
    schemaVersion: manifest.schema_version,
    executionId: expectedId,
    nextCursor,
    outputs: manifest.outputs.map(parseNativeManifestOutput),
    raw: manifest,
  };
}

export function parseResults(
  body: unknown,
  expectedId: string,
  manifest: JsonRecord | null = null,
): WorkflowResults {
  const row = record(body, "workflow results response");
  if (manifest !== null && !isNativeResultManifest(manifest)) {
    invalid("Result manifest was not parsed by the native manifest parser");
  }
  const nativeManifest = manifest;
  if (text(row, "execution_id") !== expectedId) invalid("Results response id differs from the requested id");
  const results = record(row.results, "results");
  const stepMap = optionalRecord(results.steps);
  const steps = Object.fromEntries(Object.entries(stepMap).filter((entry): entry is [string, JsonRecord] => isRecord(entry[1])));
  return {
    executionId: expectedId,
    executionStatus: text(row, "execution_status"),
    progress: numberOrNull(row.progress),
    error: row.error ?? null,
    workflowVersion: textOrEmpty(row, "workflow_version"),
    sourceSha256: textOrEmpty(row, "source_sha256"),
    durableJobId: text(row, "durable_job_id"),
    steps,
    final: results.final ?? null,
    artifacts: Array.isArray(row.artifacts) ? row.artifacts : [],
    manifest: nativeManifest?.raw ?? null,
    nativeManifest,
    raw: row,
  };
}

function isNativeResultManifest(manifest: JsonRecord): manifest is NativeResultManifest {
  return (
    (manifest.schemaVersion === 1 || manifest.schemaVersion === "1.0") &&
    typeof manifest.executionId === "string" &&
    Array.isArray(manifest.outputs) &&
    isRecord(manifest.raw)
  );
}

function parseNativeManifestOutput(value: unknown, index: number): NativeManifestOutput {
  const output = record(value, `result manifest outputs[${index}]`);
  return {
    step: nativeManifestText(output, "step"),
    bucket: text(output, "bucket"),
    key: validateObjectKey(text(output, "key")),
    role: nativeManifestText(output, "role"),
    partial: optionalBoolean(output, "partial"),
    storage: nativeManifestText(output, "storage"),
    version: nativeManifestText(output, "version"),
    etag: nativeManifestText(output, "etag"),
    sizeBytes: nativeManifestSize(output.size_bytes),
    mediaType: nativeManifestText(output, "media_type"),
    checksum: parseNativeManifestChecksum(output.checksum),
    playbackCandidates: parsePlaybackCandidates(output.playback_candidates ?? undefined),
    raw: output,
  };
}

function nativeManifestText(row: JsonRecord, key: string): string | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") invalid(`result manifest output ${key} must be a string or null`);
  return value;
}

function nativeManifestSize(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    invalid("result manifest output size_bytes must be a non-negative safe integer or null");
  }
  return value;
}

function parseNativeManifestChecksum(value: unknown): NativeManifestChecksum | null {
  if (value === null || value === undefined) return null;
  const checksum = record(value, "result manifest output checksum");
  return {
    value: text(checksum, "value"),
    state: text(checksum, "state"),
    algorithm: checksum.algorithm === undefined ? "sha256" : text(checksum, "algorithm"),
  };
}

export function validateObjectKey(key: string): string {
  const parts = key.split("/");
  if (!key || key.startsWith("/") || key.includes("\0") || parts.some((part) => !part || part === "." || part === "..")) {
    throw new WorkflowClientError("download_policy_refused", `Owner returned an unsafe output key: ${key}`);
  }
  return key;
}

function parseProvenance(value: unknown, output: { bucket: string; key: string; step: string }): OutputProvenance | null {
  if (value === null || value === undefined) return null;
  const row = record(value, "output provenance");
  const provenance = {
    bucket: text(row, "bucket"),
    key: text(row, "key"),
    executionId: text(row, "execution_id"),
    step: text(row, "step"),
    sourceKind: text(row, "source_kind"),
    sha256State: text(row, "sha256_state"),
    sha256: checkedSha(text(row, "sha256"), "output sha256"),
    size: numberOrNull(row.size),
    contentType: optionalText(row, "content_type"),
    raw: row,
  };
  if (provenance.bucket !== output.bucket || provenance.key !== output.key || provenance.step !== output.step) {
    invalid("Output provenance does not match its declared output");
  }
  return provenance;
}

function playbackCandidateText(row: JsonRecord, key: "bucket" | "key" | "kind"): string | null | undefined {
  const value = row[key];
  if (value === undefined || value === null) return value;
  if (typeof value !== "string") invalid(`playback candidate ${key} must be a string or null`);
  return value;
}

function parsePlaybackCandidates(value: unknown): readonly PlaybackCandidate[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) invalid("playback_candidates must be an array");
  return value.map((item) => {
    const candidate = record(item, "playback candidate");
    const parsed: PlaybackCandidate = {};
    for (const key of ["bucket", "key", "kind"] as const) {
      if (candidate[key] !== undefined) parsed[key] = playbackCandidateText(candidate, key);
    }
    return parsed;
  });
}

export function parseDeclaredOutputs(body: unknown, expectedId: string): DeclaredOutputs {
  const row = record(body, "declared outputs response");
  if (text(row, "execution_id") !== expectedId) invalid("Outputs response id differs from the requested id");
  if (row.outputs_source !== "run_record" && row.outputs_source !== "provenance") invalid("Unknown outputs_source");
  if (!Array.isArray(row.outputs)) invalid("declared outputs must be an array");
  const outputs: DeclaredOutput[] = row.outputs.map((item, index) => {
    const output = record(item, `outputs[${index}]`);
    const base = {
      step: text(output, "step"),
      bucket: text(output, "bucket"),
      key: validateObjectKey(text(output, "key")),
    };
    return {
      ...base,
      provenance: parseProvenance(output.provenance, base),
      playbackCandidates: parsePlaybackCandidates(output.playback_candidates),
    };
  });
  return {
    executionId: expectedId,
    executionStatus: text(row, "execution_status"),
    outputsSource: row.outputs_source,
    outputs,
  };
}
