import { describe, expect, it } from "vitest";

import { createWorkflowClient } from "../../src/workflows/client";
import { createFetchWorkflowTransport } from "../../src/workflows/fetch-transport";
import { canonicalWorkflowJson, parseJsonBody, sameWorkflowJson } from "../../src/workflows/parse";
import type { WorkflowDefinition } from "../../src/workflows/types";

const CORPUS_RAW = String.raw`{
  "int": 42,
  "int_zero": 0,
  "float_zero": 0.0,
  "negative_zero": -0.0,
  "integer_negative_zero": -0,
  "fraction": 1.5,
  "small": 1e-7,
  "fixed_small_boundary": 0.0001,
  "scientific_small_boundary": 0.00001,
  "fixed_large_boundary": 1000000000000000.0,
  "scientific_large_boundary": 1e16,
  "large": 1e20,
  "safe": 9007199254740991,
  "nested": {"array": [1, 2.0, {"z": false, "a": null}]},
  "unicode": "é雪😀\u2028",
  "control": "\u0000\b\f\n\r\t\u001f"
}`;

// Generated locally by umrs.workflow_plans.canonical_json(json.loads(CORPUS_RAW)).
const CORPUS_PYTHON_CANONICAL = String.raw`{"control":"\u0000\b\f\n\r\t\u001f","fixed_large_boundary":1000000000000000.0,"fixed_small_boundary":0.0001,"float_zero":0.0,"fraction":1.5,"int":42,"int_zero":0,"integer_negative_zero":0,"large":1e+20,"negative_zero":-0.0,"nested":{"array":[1,2.0,{"a":null,"z":false}]},"safe":9007199254740991,"scientific_large_boundary":1e+16,"scientific_small_boundary":1e-05,"small":1e-07,"unicode":"\u00e9\u96ea\ud83d\ude00\u2028"}`;

const REAL_NAME = "steplane_two_step_48bea50bb8";
const REAL_SOURCE = "2cd5af326c161567c0861f689f69d0ae4024e15100e3a6228ba624228e03d6c1";
const REAL_DIGEST = "929dfe6985cf0974f3e699a19db1332b911fb6f375b0fc9fe27ac2d801023844";
const REAL_PRINCIPAL = "rw2o48bea50bb8";
const REAL_BUCKET = "rw2o48bea50bb8.default.rw2be99b231bd64";

// Sanitized real RW-2 owner response: the significant literal is exactly 0.0.
const REAL_PLAN_RESPONSE = `{
  "status":"ok",
  "plan_id":"plan-929dfe6985cf0974f3e699a1",
  "digest":"${REAL_DIGEST}",
  "expires_at":"2026-11-28T16:56:13Z",
  "signed":{
    "project_id":"default",
    "user_id":"${REAL_PRINCIPAL}",
    "workflow_name":"${REAL_NAME}",
    "version":"1.0.0",
    "source_sha256":"${REAL_SOURCE}",
    "parameters":{"bucket":"${REAL_BUCKET}"},
    "input_files":null,
    "lane":"podman-staged",
    "partition":null,
    "account":null,
    "gpu_steps":0,
    "max_wall_seconds":7200,
    "max_gpu_hours":0.0,
    "expires_at":"2026-11-28T16:56:13Z"
  },
  "workflow_name":"${REAL_NAME}",
  "version":"1.0.0",
  "source_sha256":"${REAL_SOURCE}",
  "steps":[
    {"name":"review","lane":"inproc","gate":true,"gpu":false,"gpus":0,"attempt_seconds":0,"attempts":1,"max_wall_seconds":0},
    {"name":"produce","lane":"podman-staged","gate":false,"gpu":false,"gpus":0,"attempt_seconds":3600,"attempts":1,"max_wall_seconds":3600},
    {"name":"consume","lane":"podman-staged","gate":false,"gpu":false,"gpus":0,"attempt_seconds":3600,"attempts":1,"max_wall_seconds":3600}
  ],
  "lane":"podman-staged",
  "partition":null,
  "account":null,
  "gpu_steps":0,
  "max_wall_seconds":7200,
  "max_gpu_hours":0.0,
  "quota":{"active_units":0,"max_units":4},
  "auto_commit_max_gpu_hours":null,
  "require_plan":false,
  "auto_commit_allowed":false,
  "requires_intent":false,
  "grant_id":null
}`;

// Generated locally by canonical_json({"signed": ..., "digest": ..., "auto": False}).
const REAL_PYTHON_COMMIT_BODY = `{"auto":false,"digest":"${REAL_DIGEST}","signed":{"account":null,"expires_at":"2026-11-28T16:56:13Z","gpu_steps":0,"input_files":null,"lane":"podman-staged","max_gpu_hours":0.0,"max_wall_seconds":7200,"parameters":{"bucket":"${REAL_BUCKET}"},"partition":null,"project_id":"default","source_sha256":"${REAL_SOURCE}","user_id":"${REAL_PRINCIPAL}","version":"1.0.0","workflow_name":"${REAL_NAME}"}}`;

function jsonResponse(body: string): Response {
  return {
    status: 200,
    headers: new Headers({ "content-type": "application/json" }),
    text: async () => body,
  } as Response;
}

function realDefinition(): WorkflowDefinition {
  return {
    ref: { name: REAL_NAME, version: "1.0.0" },
    sourceSha256: REAL_SOURCE,
    description: "Sanitized real proof fixture",
    parameterSchema: {},
    steps: [],
    raw: {},
  };
}

function realCommitResponse(): string {
  return JSON.stringify({
    status: "ok",
    workflow_name: REAL_NAME,
    workflow_version: "1.0.0",
    source_sha256: REAL_SOURCE,
    execution_id: "wf-fixture",
    durable_job_id: "job-fixture",
    plan_id: "plan-929dfe6985cf0974f3e699a1",
    existing_run: false,
  });
}

describe("UMRS Python canonical JSON compatibility", () => {
  it("matches the authority across number, nesting, Unicode and control-character corpus", () => {
    const parsed = parseJsonBody(CORPUS_RAW);
    expect(canonicalWorkflowJson(parsed)).toBe(CORPUS_PYTHON_CANONICAL);
  });

  it("retains structural JSON equality independent of retained float lexemes", () => {
    const parsed = parseJsonBody('{"zero":0.0,"nested":[1,2.0,-0.0]}');
    expect(sameWorkflowJson(parsed, { nested: [1, 2, 0], zero: 0 })).toBe(true);
    expect(sameWorkflowJson(parsed, { nested: [1, 2, 1], zero: 0 })).toBe(false);
  });

  it("sorts keys by Python Unicode code points and cannot confuse owner strings with tagged numbers", () => {
    const raw = String.raw`{"😀":1,"\ue000":2,"é":3,"a":"__R4_JSON_NUMBER_","text":"1e-7"}`;
    expect(canonicalWorkflowJson(parseJsonBody(raw))).toBe(
      String.raw`{"a":"__R4_JSON_NUMBER_","text":"1e-7","\u00e9":3,"\ue000":2,"\ud83d\ude00":1}`,
    );
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    "refuses ambiguous or non-finite direct number %s",
    (value) => {
      expect(() => canonicalWorkflowJson({ value })).toThrowError(expect.objectContaining({ code: "plan_binding_mismatch" }));
    },
  );

  it("refuses BigInt rather than silently changing its JSON type", () => {
    expect(() => canonicalWorkflowJson({ value: 2n ** 54n })).toThrowError(
      expect.objectContaining({ code: "plan_binding_mismatch" }),
    );
  });

  it.each([
    '{"value":9007199254740992}',
    '{"value":-9007199254740992}',
    '{"value":1e400}',
    '{"value":-1e400}',
    '{"value":NaN}',
    '{"value":Infinity}',
  ])("fails closed for an unsafe owner number or non-JSON numeric literal: %s", (raw) => {
    expect(() => parseJsonBody(raw)).toThrowError(expect.objectContaining({ code: "invalid_owner_response" }));
  });
});

describe("real RW-2 signed-plan commit regression", () => {
  it("preserves the owner float through raw response parsing and actual fetch commit bytes", async () => {
    let outboundCommitBody: string | undefined;
    const fetcher: typeof fetch = async (input, init) => {
      const path = String(input);
      if (path === "/gw/buckets") {
        return jsonResponse(JSON.stringify({
          buckets: [{
            bucket: REAL_BUCKET,
            output_bucket: `${REAL_BUCKET}-output`,
            owner: REAL_PRINCIPAL,
            project: "default",
            kind: "personal",
          }],
        }));
      }
      if (path === `/gw/workflows/${REAL_NAME}/plan`) return jsonResponse(REAL_PLAN_RESPONSE);
      if (path === `/gw/workflows/${REAL_NAME}/commit`) {
        outboundCommitBody = String(init?.body);
        return jsonResponse(realCommitResponse());
      }
      throw new Error(`Unexpected owner request: ${path}`);
    };
    const workflows = createWorkflowClient({
      transport: createFetchWorkflowTransport(fetcher),
      projectId: "default",
      principal: REAL_PRINCIPAL,
    });

    const plan = await workflows.plan(realDefinition(), { parameters: { bucket: REAL_BUCKET } });
    const signedIdentity = plan.signed;
    expect(plan.signed.max_gpu_hours).toBe(0);
    await workflows.commit(plan);

    expect(plan.signed).toBe(signedIdentity);
    expect(outboundCommitBody, `exact body sent by fetch: ${outboundCommitBody ?? "<no commit>"}`).toBe(REAL_PYTHON_COMMIT_BODY);
  });
});
