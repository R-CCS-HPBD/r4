import assert from "node:assert/strict";

import { parseDefinition, parsePlan } from "../../src/workflows/parse";
import type {
  BucketPair,
  JsonRecord,
  WorkflowTransport,
  WorkflowTransportRequest,
  WorkflowTransportResponse,
} from "../../src/workflows/types";

export const NAME = "steplane_two_step_fixture";
export const VERSION = "1.0.0";
export const SHA = "a".repeat(64);
export const DIGEST = "b".repeat(64);
export const BUCKET = "scientist.default.fixture";
export const OUTPUT_BUCKET = `${BUCKET}-output`;
export const PRINCIPAL = "scientist";
export const PROJECT = "default";
export const EXECUTION_ID = "wf-fixture00001";
export const JOB_ID = "job-fixture0001";
export const GRANT_ID = "c".repeat(32);

export interface ExpectedCall {
  method: "GET" | "POST";
  path: string;
  query?: Readonly<Record<string, string>>;
  body?: unknown;
  payload?: unknown;
  rawBody?: string;
  status?: number;
  code?: string;
}

export const LIST_PATH = "/gw/workflows";

export function workflowListBody(rows?: JsonRecord[]): JsonRecord {
  const workflows = rows ?? [
    { name: NAME, version: VERSION, versions: [VERSION], description: "Synthetic uploaded-step fixture", scope: "user", user_id: PRINCIPAL },
  ];
  return { status: "ok", count: workflows.length, workflows };
}

/** How the read of the workflow list is answered; it is not one of the ordered calls. */
export type ListReply = Pick<ExpectedCall, "payload" | "rawBody" | "status" | "code">;

/**
 * Strict ordered transport double; every reply is a fixture, never an executor.
 * The page reads the list of workflows once when it opens, beside whatever the
 * test drives: that read is answered from `listReplies` (the last one repeats)
 * and recorded in `listCalls`, so `calls` stays the exact ordered sequence of
 * describe, plan, commit and run requests.
 */
export class FakeTransport implements WorkflowTransport {
  readonly calls: WorkflowTransportRequest[] = [];
  readonly listCalls: WorkflowTransportRequest[] = [];
  private readonly expected: ExpectedCall[];
  private readonly listReplies: ListReply[];

  constructor(expected: ExpectedCall[] = [], listReplies: ListReply[] = [{ payload: workflowListBody() }]) {
    this.expected = [...expected];
    this.listReplies = [...listReplies];
  }

  async request(request: WorkflowTransportRequest): Promise<WorkflowTransportResponse> {
    if (request.method === "GET" && request.path === LIST_PATH) return this.answerList(request);
    this.calls.push(request);
    const next = this.expected.shift();
    assertExpected(request, next);
    return fakeResponse(next!);
  }

  private answerList(request: WorkflowTransportRequest): WorkflowTransportResponse {
    this.listCalls.push(request);
    const reply = this.listReplies.length > 1 ? this.listReplies.shift()! : this.listReplies[0]!;
    return fakeResponse(reply);
  }

  get remaining(): number {
    return this.expected.length;
  }

  get jobMutationCalls(): WorkflowTransportRequest[] {
    return this.calls.filter((call) => call.path.includes("/commit") || call.path.includes("/trigger"));
  }
}

function assertExpected(request: WorkflowTransportRequest, next: ExpectedCall | undefined): void {
  assert(next, `Unexpected ${request.method} ${request.path}`);
  assert.equal(request.method, next.method);
  assert.equal(request.path, next.path);
  if (next.query !== undefined) assert.deepEqual(request.query, next.query);
  if (next.body !== undefined) assert.deepEqual(request.body, next.body);
}

function fakeResponse(next: ListReply): WorkflowTransportResponse {
  return {
    status: next.status ?? 200,
    body: next.rawBody ?? JSON.stringify(next.payload ?? {}),
    headers: next.code ? { "x-platform-error-code": next.code } : {},
  };
}

export function bucketPair(): BucketPair {
  return { bucket: BUCKET, outputBucket: OUTPUT_BUCKET, owner: PRINCIPAL, project: PROJECT, kind: "personal" };
}

export function bucketListBody(kind = "personal"): JsonRecord {
  return {
    buckets: [
      {
        ...bucketPair(),
        output_bucket: OUTPUT_BUCKET,
        access: [],
        alias: "fixture",
        kind,
      },
    ],
  };
}

export function describeBody(): JsonRecord {
  return {
    status: "ok",
    workflow_name: NAME,
    version: VERSION,
    versions: [VERSION],
    source_sha256: SHA,
    description: "Synthetic uploaded-step fixture",
    parameter_schema: {
      type: "object",
      properties: { bucket: { type: "string" }, marker: { type: "string" } },
      required: ["bucket"],
    },
    steps: [
      { name: "review", gate: true, depends_on: [] },
      { name: "produce", entrypoint: "two_step:Produce", depends_on: ["review"] },
      { name: "consume", entrypoint: "two_step:Consume", depends_on: ["produce"] },
    ],
  };
}

export function planSteps(lane = "podman-staged"): JsonRecord[] {
  return [
    {
      name: "review",
      lane: "inproc",
      gate: true,
      gpu: false,
      gpus: 0,
      attempt_seconds: 0,
      attempts: 1,
      max_wall_seconds: 0,
    },
    {
      name: "produce",
      lane,
      gate: false,
      gpu: false,
      gpus: 0,
      attempt_seconds: 3600,
      attempts: 1,
      max_wall_seconds: 3600,
    },
    {
      name: "consume",
      lane,
      gate: false,
      gpu: false,
      gpus: 0,
      attempt_seconds: 3600,
      attempts: 1,
      max_wall_seconds: 3600,
    },
  ];
}

export function planBody(overrides: JsonRecord = {}): JsonRecord {
  const signedOverrides = overrides.signed as JsonRecord | undefined;
  const signed = {
    project_id: PROJECT,
    user_id: PRINCIPAL,
    workflow_name: NAME,
    version: VERSION,
    source_sha256: SHA,
    parameters: { bucket: BUCKET, marker: "fixture" },
    input_files: null,
    lane: typeof overrides.lane === "string" ? overrides.lane : "podman-staged",
    partition: null,
    account: null,
    gpu_steps: 0,
    max_wall_seconds: 7200,
    max_gpu_hours: 0,
    expires_at: "2026-11-28T12:00:00+00:00",
    ...signedOverrides,
  };
  return {
    status: "ok",
    plan_id: `plan-${DIGEST.slice(0, 24)}`,
    digest: DIGEST,
    expires_at: "2026-11-28T12:00:00+00:00",
    workflow_name: NAME,
    version: VERSION,
    source_sha256: SHA,
    steps: planSteps(typeof overrides.lane === "string" ? overrides.lane : "podman-staged"),
    lane: "podman-staged",
    partition: null,
    account: null,
    gpu_steps: 0,
    max_wall_seconds: 7200,
    max_gpu_hours: 0,
    quota: { active_units: 0, max_units: 0 },
    auto_commit_max_gpu_hours: null,
    require_plan: true,
    auto_commit_allowed: false,
    requires_intent: false,
    grant_id: null,
    ...overrides,
    signed,
  };
}

export function definitionFixture() {
  return parseDefinition(describeBody(), { name: NAME, version: VERSION });
}

export function planFixture(overrides: JsonRecord = {}) {
  return parsePlan(planBody(overrides), definitionFixture(), bucketPair(), PRINCIPAL, PROJECT, {
    parameters: { bucket: BUCKET, marker: "fixture" },
  });
}

export function planCall(payload: JsonRecord = planBody()): ExpectedCall {
  return {
    method: "POST",
    path: `/gw/workflows/${NAME}/plan`,
    body: { parameters: { bucket: BUCKET, marker: "fixture" }, version: VERSION },
    payload,
  };
}

export function commitBody(existingRun = false, extra: JsonRecord = {}): JsonRecord {
  return {
    status: "ok",
    action: "commit",
    workflow_name: NAME,
    workflow_version: VERSION,
    source_sha256: SHA,
    execution_id: EXECUTION_ID,
    durable_job_id: JOB_ID,
    plan_id: `plan-${DIGEST.slice(0, 24)}`,
    existing_run: existingRun,
    ...extra,
  };
}

export function commitCall(existingRun = false, extra: JsonRecord = {}): ExpectedCall {
  const plan = planFixture();
  return {
    method: "POST",
    path: `/gw/workflows/${NAME}/commit`,
    body: { signed: plan.signed, digest: DIGEST, auto: false },
    payload: commitBody(existingRun, extra),
  };
}

export function executionBody(status = "running", reviewStatus = "running"): JsonRecord {
  return {
    status: "ok",
    execution: {
      execution_id: EXECUTION_ID,
      workflow_name: NAME,
      workflow_version: VERSION,
      source_sha256: SHA,
      status,
      progress: status === "succeeded" ? 1 : 0.25,
      durable_job_id: JOB_ID,
      params: { bucket: BUCKET },
      steps: [
        { name: "review", status: reviewStatus, started_at: 1, finished_at: null, progress: 0 },
        { name: "produce", status: status === "succeeded" ? "succeeded" : "pending", progress: status === "succeeded" ? 1 : 0 },
        { name: "consume", status: status === "succeeded" ? "succeeded" : "pending", progress: status === "succeeded" ? 1 : 0 },
      ],
      gates: {},
      cancel_requested: false,
    },
  };
}

export function resultsBody(): JsonRecord {
  return {
    status: "ok",
    execution_id: EXECUTION_ID,
    execution_status: "succeeded",
    progress: 1,
    workflow_version: VERSION,
    source_sha256: SHA,
    durable_job_id: JOB_ID,
    results: {
      steps: {
        produce: { output_keys: [`runs/${EXECUTION_ID}/produce/produced.txt`], extra: { network: "blocked" } },
        consume: { output_keys: [`runs/${EXECUTION_ID}/consume/consumed.json`], extra: { chained: "FIXTURE" } },
      },
      final: null,
    },
    artifacts: ["do-not-turn-this-arbitrary-string-into-a-download"],
  };
}

function provenance(step: string, name: string): JsonRecord {
  const key = `runs/${EXECUTION_ID}/${step}/${name}`;
  return {
    bucket: OUTPUT_BUCKET,
    key,
    execution_id: EXECUTION_ID,
    step,
    source_kind: "step_output",
    sha256_state: "verified",
    sha256: step === "produce" ? "d".repeat(64) : "e".repeat(64),
    size: step === "produce" ? 7 : 18,
    content_type: step === "produce" ? "text/plain" : "application/json",
  };
}

export function declaredOutputsBody(): JsonRecord {
  return {
    status: "ok",
    execution_id: EXECUTION_ID,
    execution_status: "succeeded",
    outputs_source: "run_record",
    outputs: [
      {
        step: "produce",
        bucket: OUTPUT_BUCKET,
        key: `runs/${EXECUTION_ID}/produce/produced.txt`,
        provenance: provenance("produce", "produced.txt"),
      },
      {
        step: "consume",
        bucket: OUTPUT_BUCKET,
        key: `runs/${EXECUTION_ID}/consume/consumed.json`,
        provenance: provenance("consume", "consumed.json"),
      },
    ],
  };
}

export function bucketListCall(payload = bucketListBody()): ExpectedCall {
  return { method: "GET", path: "/gw/buckets", payload };
}

export function describeCall(): ExpectedCall {
  return {
    method: "GET",
    path: `/gw/workflows/${NAME}`,
    query: { version: VERSION },
    payload: describeBody(),
  };
}
