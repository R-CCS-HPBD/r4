import { runWorkflowAbortable } from "./abort";
import { authoritativePlan } from "./authority";
import { assertPlanIntegrity, commitCapability } from "./capability";
import { outputDownloadReferences } from "./downloads";
import {
  isRecord,
  parseCreatedBucket,
  parseDeclaredOutputs,
  parseDefinition,
  parseExecution,
  parseExecutionErrors,
  parseExecutionLogs,
  parseExecutionPage,
  parseImmutableRef,
  parseJsonBody,
  parseOwnedBuckets,
  parsePlan,
  parseResultManifest,
  parseResults,
  parseWorkflowList,
  parseCommit,
  selectOwnedBucket,
} from "./parse";
import { pollWorkflowExecution } from "./polling";
import type {
  BucketPair,
  DeclaredOutputs,
  GateDecisionOptions,
  JsonRecord,
  NativeResultManifest,
  OutputDownloadReference,
  PlanRunOptions,
  PollOptions,
  WorkflowClientOptions,
  WorkflowCommit,
  WorkflowDefinition,
  WorkflowExecution,
  WorkflowExecutionErrors,
  WorkflowExecutionErrorsOptions,
  WorkflowExecutionListOptions,
  WorkflowExecutionLogs,
  WorkflowExecutionLogsOptions,
  WorkflowExecutionPage,
  WorkflowListRow,
  WorkflowPlan,
  WorkflowRequestOptions,
  WorkflowResults,
  WorkflowTransport,
  WorkflowTransportRequest,
  WorkflowTransportResponse,
} from "./types";
import { WorkflowClientError, WorkflowOwnerRefusal } from "./types";

function header(response: WorkflowTransportResponse, name: string): string | null {
  const wanted = name.toLowerCase();
  const found = Object.entries(response.headers ?? {}).find(([key]) => key.toLowerCase() === wanted);
  return found?.[1] || null;
}

function errorMessage(body: unknown, raw: string, status: number): string {
  if (!isRecord(body)) return raw || `HTTP ${status}`;
  if (typeof body.detail === "string") return body.detail;
  if (typeof body.message === "string") return body.message;
  if (typeof body.error === "string") return body.error;
  if (isRecord(body.error) && typeof body.error.message === "string") return body.error.message;
  return raw || `HTTP ${status}`;
}

function tryJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function ownerRefusal(response: WorkflowTransportResponse, body: unknown): WorkflowOwnerRefusal {
  const detail = isRecord(body) ? body.detail : undefined;
  const bodyCode = isRecord(body) && typeof body.code === "string" ? body.code : null;
  return new WorkflowOwnerRefusal({
    status: response.status,
    code: header(response, "x-platform-error-code") ?? bodyCode,
    detail,
    body: response.body,
    responseBody: body,
    message: errorMessage(body, response.body, response.status),
  });
}

async function ownerJson(transport: WorkflowTransport, request: WorkflowTransportRequest): Promise<unknown> {
  const response = await transport.request(request);
  const body = tryJson(response.body);
  const refused = response.status < 200 || response.status >= 300 || (isRecord(body) && body.status === "error");
  if (refused) throw ownerRefusal(response, body);
  return parseJsonBody(response.body);
}

function pathId(value: string, label: string): string {
  if (!value) throw new WorkflowClientError("invalid_identifier", `${label} must not be empty`);
  return encodeURIComponent(value);
}

export interface WorkflowClient {
  /** The workflows the caller may run (own, shared and the platform's). Read only. */
  listWorkflows(options?: WorkflowRequestOptions): Promise<WorkflowListRow[]>;
  describe(ref: string): Promise<WorkflowDefinition>;
  listBuckets(): Promise<BucketPair[]>;
  createBucket(alias: string): Promise<BucketPair>;
  plan(definition: WorkflowDefinition, options?: PlanRunOptions): Promise<WorkflowPlan>;
  commit(plan: WorkflowPlan): Promise<WorkflowCommit>;
  recommit(plan: WorkflowPlan): Promise<WorkflowCommit>;
  executions(options?: WorkflowExecutionListOptions): Promise<WorkflowExecutionPage>;
  status(executionId: string, options?: WorkflowRequestOptions): Promise<WorkflowExecution>;
  errors(executionId: string, options?: WorkflowExecutionErrorsOptions): Promise<WorkflowExecutionErrors>;
  logs(executionId: string, options?: WorkflowExecutionLogsOptions): Promise<WorkflowExecutionLogs>;
  poll(executionId: string, options?: PollOptions): Promise<WorkflowExecution>;
  decideGate(executionId: string, stepName: string, decision: GateDecisionOptions): Promise<WorkflowExecution>;
  results(executionId: string): Promise<WorkflowResults>;
  declaredOutputs(executionId: string): Promise<DeclaredOutputs>;
  downloadReferences(executionId: string, plan: WorkflowPlan): Promise<OutputDownloadReference[]>;
}

function sessionBinding(options: WorkflowClientOptions): WorkflowClientOptions {
  if (!options.projectId || !options.principal) {
    throw new WorkflowClientError("missing_session_binding", "A verified project and principal are required");
  }
  return { transport: options.transport, projectId: options.projectId, principal: options.principal };
}

function requestOwner(
  session: WorkflowClientOptions,
  method: "GET" | "POST",
  path: string,
  body?: JsonRecord,
  query?: Record<string, string>,
  options: WorkflowRequestOptions = {},
): Promise<unknown> {
  const headers: Record<string, string> = { accept: "application/json", "X-Project-ID": session.projectId };
  if (body !== undefined) headers["content-type"] = "application/json";
  return runWorkflowAbortable(
    (signal) => ownerJson(session.transport, { method, path, headers, body, query, signal }),
    options,
  );
}

async function listWorkflowsWith(
  session: WorkflowClientOptions,
  options: WorkflowRequestOptions = {},
): Promise<WorkflowListRow[]> {
  const body = await requestOwner(session, "GET", "/gw/workflows", undefined, undefined, options);
  return parseWorkflowList(body);
}

async function describeWith(session: WorkflowClientOptions, ref: string): Promise<WorkflowDefinition> {
  const requested = parseImmutableRef(ref);
  const body = await requestOwner(
    session,
    "GET",
    `/gw/workflows/${pathId(requested.name, "workflow name")}`,
    undefined,
    { version: requested.version },
  );
  return parseDefinition(body, requested);
}

async function listBucketsWith(session: WorkflowClientOptions): Promise<BucketPair[]> {
  const body = await requestOwner(session, "GET", "/gw/buckets");
  return parseOwnedBuckets(body, session.principal);
}

async function createBucketWith(session: WorkflowClientOptions, alias: string): Promise<BucketPair> {
  if (!alias.trim()) throw new WorkflowClientError("invalid_bucket_alias", "A non-empty bucket alias is required");
  const body = await requestOwner(session, "POST", "/gw/buckets", { project: session.projectId, alias: alias.trim() });
  return parseCreatedBucket(body, session.principal);
}

async function selectedBucket(
  session: WorkflowClientOptions,
  parameters: JsonRecord,
): Promise<{ pair: BucketPair; parameters: JsonRecord }> {
  const rawBucket = parameters.bucket;
  if (typeof rawBucket !== "string" || !rawBucket.trim()) {
    throw new WorkflowClientError(
      "output_bucket_required",
      "A fresh uploaded-step run requires parameters.bucket naming a caller-owned input bucket and its -output pair",
    );
  }
  if (parameters.project_id !== undefined && parameters.project_id !== session.projectId) {
    throw new WorkflowClientError("project_binding_mismatch", "Workflow parameters cannot select another project");
  }
  const bucket = rawBucket.trim();
  const body = await requestOwner(session, "GET", "/gw/buckets");
  const pair = selectOwnedBucket(body, bucket, session.principal);
  return { pair, parameters: { ...parameters, bucket } };
}

/** Plan only; the mandatory bucket read and /plan route create no execution. */
async function planWith(
  session: WorkflowClientOptions,
  definition: WorkflowDefinition,
  options: PlanRunOptions,
): Promise<WorkflowPlan> {
  const selected = await selectedBucket(session, options.parameters ?? {});
  const payload: JsonRecord = { parameters: selected.parameters, version: definition.ref.version };
  const inputFiles = options.inputFiles?.length ? [...options.inputFiles] : undefined;
  if (inputFiles !== undefined) payload.input_files = inputFiles;
  const body = await requestOwner(
    session,
    "POST",
    `/gw/workflows/${pathId(definition.ref.name, "workflow name")}/plan`,
    payload,
  );
  return parsePlan(body, definition, selected.pair, session.principal, session.projectId, {
    parameters: selected.parameters,
    inputFiles,
  });
}

function assertSessionPlanBinding(session: WorkflowClientOptions, plan: WorkflowPlan): void {
  if (plan.projectId !== session.projectId) {
    throw new WorkflowClientError("project_binding_mismatch", "The signed plan belongs to another client project");
  }
  if (plan.userId !== session.principal) {
    throw new WorkflowClientError("plan_binding_mismatch", "The signed plan belongs to another session principal");
  }
  assertPlanIntegrity(plan);
}

/** Explicit human commit of this exact plan; auto is never requested. */
async function commitWith(session: WorkflowClientOptions, plan: WorkflowPlan): Promise<WorkflowCommit> {
  assertSessionPlanBinding(session, plan);
  const capability = commitCapability(plan);
  if (capability.kind === "degraded") throw new WorkflowClientError(capability.code, capability.message, capability.action);
  const authority = authoritativePlan(plan);
  const body = await requestOwner(
    session,
    "POST",
    `/gw/workflows/${pathId(authority.ref.name, "workflow name")}/commit`,
    { signed: authority.signed, digest: authority.digest, auto: false },
  );
  return parseCommit(body, authority);
}

async function recommitWith(session: WorkflowClientOptions, plan: WorkflowPlan): Promise<WorkflowCommit> {
  assertSessionPlanBinding(session, plan);
  if (plan.grantId !== null) {
    throw new WorkflowClientError(
      "grant_recommit_unsupported",
      "UMRS does not provide idempotent recommit for a grant-backed plan; read the existing execution status or create a fresh plan. No second commit request was sent and the signed plan is unchanged.",
      "use_existing_execution_or_plan_again",
    );
  }
  return commitWith(session, plan);
}

async function statusWith(
  session: WorkflowClientOptions,
  executionId: string,
  options: WorkflowRequestOptions = {},
): Promise<WorkflowExecution> {
  const body = await requestOwner(
    session,
    "GET",
    `/gw/workflows/executions/${pathId(executionId, "execution id")}`,
    undefined,
    undefined,
    options,
  );
  return parseExecution(body, executionId);
}

async function errorsWith(
  session: WorkflowClientOptions,
  executionId: string,
  options: WorkflowExecutionErrorsOptions = {},
): Promise<WorkflowExecutionErrors> {
  const query: Record<string, string> = {};
  if (options.tail !== undefined) {
    if (!Number.isInteger(options.tail) || options.tail < 1) {
      throw new WorkflowClientError("invalid_error_tail", "Error-log tail must be a positive integer");
    }
    query.tail = String(options.tail);
  }
  const body = await requestOwner(
    session,
    "GET",
    `/gw/workflows/executions/${pathId(executionId, "execution id")}/errors`,
    undefined,
    query,
    options,
  );
  return parseExecutionErrors(body, executionId);
}

async function logsWith(
  session: WorkflowClientOptions,
  executionId: string,
  options: WorkflowExecutionLogsOptions = {},
): Promise<WorkflowExecutionLogs> {
  const query: Record<string, string> = {};
  if (options.tail !== undefined) {
    if (!Number.isInteger(options.tail) || options.tail < 1) {
      throw new WorkflowClientError("invalid_log_tail", "Log tail must be a positive integer");
    }
    query.tail = String(options.tail);
  }
  const body = await requestOwner(
    session,
    "GET",
    `/gw/workflows/executions/${pathId(executionId, "execution id")}/logs`,
    undefined,
    query,
    options,
  );
  return parseExecutionLogs(body, executionId);
}

async function executionsWith(
  session: WorkflowClientOptions,
  options: WorkflowExecutionListOptions,
): Promise<WorkflowExecutionPage> {
  const query: Record<string, string> = {};
  if (options.userId !== undefined) query.user_id = options.userId;
  if (options.status !== undefined) query.status = options.status;
  if (options.limit !== undefined) query.limit = String(options.limit);
  if (options.cursor !== undefined) query.cursor = options.cursor;
  const body = await requestOwner(session, "GET", "/gw/workflows/executions", undefined, query, options);
  return parseExecutionPage(body);
}

async function gateWith(
  session: WorkflowClientOptions,
  executionId: string,
  stepName: string,
  decision: GateDecisionOptions,
): Promise<WorkflowExecution> {
  const payload: JsonRecord = { approved: decision.approved };
  if (decision.comment !== undefined) payload.comment = decision.comment;
  const body = await requestOwner(
    session,
    "POST",
    `/gw/workflows/executions/${pathId(executionId, "execution id")}/steps/${pathId(stepName, "step name")}/approve`,
    payload,
  );
  return parseExecution(body, executionId);
}

async function optionalResultManifest(
  session: WorkflowClientOptions,
  executionId: string,
  id: string,
): Promise<NativeResultManifest | null> {
  let body: unknown;
  try {
    body = await requestOwner(session, "GET", `/gw/workflows/executions/${id}/manifest`);
  } catch (error) {
    if (error instanceof WorkflowOwnerRefusal && error.status === 404) return null;
    throw error;
  }
  const first = parseResultManifest(body, executionId);
  return completeResultManifest(session, executionId, id, first);
}

async function completeResultManifest(
  session: WorkflowClientOptions,
  executionId: string,
  id: string,
  first: NativeResultManifest,
): Promise<NativeResultManifest> {
  let cursor = first.nextCursor;
  if (cursor === null) return first;
  const outputs = [...first.outputs];
  const rawOutputs = first.outputs.map((output) => output.raw);
  const seenCursors = new Set([cursor]);
  while (cursor !== null) {
    const body = await requestOwner(
      session,
      "GET",
      `/gw/workflows/executions/${id}/manifest`,
      undefined,
      { cursor },
    );
    const page = parseResultManifest(body, executionId);
    if (page.nextCursor !== null && seenCursors.has(page.nextCursor)) {
      throw new WorkflowClientError("invalid_owner_response", "Result manifest next_cursor does not advance");
    }
    if (page.nextCursor !== null) seenCursors.add(page.nextCursor);
    outputs.push(...page.outputs);
    rawOutputs.push(...page.outputs.map((output) => output.raw));
    cursor = page.nextCursor;
  }
  return {
    ...first,
    nextCursor: null,
    outputs,
    raw: { ...first.raw, outputs: rawOutputs, next_cursor: null },
  };
}

async function resultsWith(session: WorkflowClientOptions, executionId: string): Promise<WorkflowResults> {
  const id = pathId(executionId, "execution id");
  const manifest = await optionalResultManifest(session, executionId, id);
  const body = await requestOwner(session, "GET", `/gw/workflows/executions/${id}/results`);
  return parseResults(body, executionId, manifest);
}

async function outputsWith(session: WorkflowClientOptions, executionId: string): Promise<DeclaredOutputs> {
  const body = await requestOwner(session, "GET", `/gw/workflows/executions/${pathId(executionId, "execution id")}/outputs`);
  return parseDeclaredOutputs(body, executionId);
}

/** Ephemeral request closures over a transport/binding; no store or scheduler. */
export function createWorkflowClient(options: WorkflowClientOptions): WorkflowClient {
  const session = sessionBinding(options);
  return {
    listWorkflows: (requestOptions = {}) => listWorkflowsWith(session, requestOptions),
    describe: (ref) => describeWith(session, ref),
    listBuckets: () => listBucketsWith(session),
    createBucket: (alias) => createBucketWith(session, alias),
    plan: (definition, planOptions = {}) => planWith(session, definition, planOptions),
    commit: (plan) => commitWith(session, plan),
    recommit: (plan) => recommitWith(session, plan),
    executions: (options = {}) => executionsWith(session, options),
    status: (executionId, requestOptions = {}) => statusWith(session, executionId, requestOptions),
    errors: (executionId, requestOptions = {}) => errorsWith(session, executionId, requestOptions),
    logs: (executionId, requestOptions = {}) => logsWith(session, executionId, requestOptions),
    poll: (executionId, pollOptions = {}) =>
      pollWorkflowExecution((requestOptions) => statusWith(session, executionId, requestOptions), pollOptions),
    decideGate: (executionId, stepName, decision) => gateWith(session, executionId, stepName, decision),
    results: (executionId) => resultsWith(session, executionId),
    declaredOutputs: (executionId) => outputsWith(session, executionId),
    downloadReferences: async (executionId, plan) => {
      assertSessionPlanBinding(session, plan);
      const authority = authoritativePlan(plan);
      const declared = await outputsWith(session, executionId);
      return outputDownloadReferences(declared, {
        executionId,
        outputBucket: authority.outputBucket,
      });
    },
  };
}
