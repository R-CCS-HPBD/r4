import assert from "node:assert/strict";
import { test } from "node:test";

import {
  fetchExecutionOutputs,
  parseExecutionOutputsManifest,
} from "../../src/media/outputs.ts";

function reply(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => typeof body === "string" ? body : JSON.stringify(body),
  };
}

function fetchReply(body, calls, status = 200) {
  return async (url, init) => {
    calls.push({ url, init });
    return reply(body, status);
  };
}

const populatedManifest = {
  status: "ok",
  execution_id: "wf/1 ?#%",
  execution_status: "succeeded",
  outputs_source: "run_record",
  server_metadata: { retained: true },
  outputs: [
    {
      step: "render",
      bucket: "results",
      key: "movies/final.mp4",
      size: 42,
      provenance: { sha256: "abc123", source_kind: "run" },
      evidence_keys: ["movies/final.mp4"],
      playback_candidates: [
        { bucket: "results", key: "movies/final.mp4", kind: "video/mp4", server_only: "kept" },
        { bucket: null, key: null, kind: null },
      ],
    },
    {
      step: "analyze",
      bucket: "results",
      key: "tables/summary.json",
      provenance: null,
      playback_candidates: [],
    },
  ],
};

test("fetches the exact encoded route and preserves a populated manifest", async () => {
  const calls = [];
  const result = await fetchExecutionOutputs(fetchReply(populatedManifest, calls), "wf/1 ?#%");

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/gw/workflows/executions/wf%2F1%20%3F%23%25/outputs");
  assert.deepEqual(calls[0].init, {
    method: "GET",
    headers: { accept: "application/json" },
    credentials: "same-origin",
  });
  assert.deepEqual(result, populatedManifest);
  assert.equal(result.outputs[0].playback_candidates[0].server_only, "kept");
  assert.equal(result.outputs[0].provenance.sha256, "abc123");
});

test("accepts an empty manifest without inventing outputs or candidates", async () => {
  const manifest = {
    status: "ok",
    execution_id: "empty-run",
    execution_status: null,
    outputs_source: "provenance",
    outputs: [],
  };
  const calls = [];

  const result = await fetchExecutionOutputs(fetchReply(manifest, calls), "empty-run");

  assert.deepEqual(result, manifest);
  assert.deepEqual(result.outputs, []);
  assert.equal(calls.length, 1);
});

test("rejects malformed JSON with a useful manifest error", async () => {
  const calls = [];

  await assert.rejects(
    fetchExecutionOutputs(fetchReply("{not json", calls), "run-1"),
    /Malformed workflow outputs manifest: invalid JSON/,
  );
});

test("fails closed for malformed manifest and nested field types", async () => {
  const validOutput = populatedManifest.outputs[0];
  const invalidPayloads = [
    null,
    [],
    {},
    { ...populatedManifest, execution_id: 7 },
    { ...populatedManifest, execution_status: 7 },
    { ...populatedManifest, outputs_source: null },
    { ...populatedManifest, status: 7 },
    { ...populatedManifest, outputs: {} },
    { ...populatedManifest, outputs: [null] },
    { ...populatedManifest, outputs: [{ ...validOutput, step: 7 }] },
    { ...populatedManifest, outputs: [{ ...validOutput, bucket: null }] },
    { ...populatedManifest, outputs: [{ ...validOutput, key: {} }] },
    { ...populatedManifest, outputs: [{ ...validOutput, size: "42" }] },
    { ...populatedManifest, outputs: [{ ...validOutput, provenance: [] }] },
    { ...populatedManifest, outputs: [{ ...validOutput, evidence_keys: [7] }] },
    { ...populatedManifest, outputs: [{ ...validOutput, playback_candidates: {} }] },
    { ...populatedManifest, outputs: [{ ...validOutput, playback_candidates: [null] }] },
    { ...populatedManifest, outputs: [{ ...validOutput, playback_candidates: [{ bucket: 7 }] }] },
  ];

  for (const payload of invalidPayloads) {
    await assert.rejects(
      fetchExecutionOutputs(fetchReply(payload, []), "run-1"),
      /Malformed workflow outputs manifest:/,
    );
  }
});

test("rejects a manifest for another execution", async () => {
  const calls = [];
  const manifest = { ...populatedManifest, execution_id: "another-run" };

  await assert.rejects(
    fetchExecutionOutputs(fetchReply(manifest, calls), "run-1"),
    /Workflow outputs manifest execution_id mismatch: expected 'run-1', received 'another-run'/,
  );
  assert.equal(calls.length, 1);
});

test("surfaces HTTP failures without parsing or constructing a location", async () => {
  const calls = [];

  await assert.rejects(
    fetchExecutionOutputs(fetchReply({ detail: "unavailable" }, calls, 503), "run-1"),
    /Workflow outputs request failed: 503/,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/gw/workflows/executions/run-1/outputs");
});

test("forwards cancellation and rejects an aborted request", async () => {
  const controller = new AbortController();
  let seenSignal;
  const pending = fetchExecutionOutputs(
    (_url, init) => {
      seenSignal = init.signal;
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      });
    },
    "run-1",
    controller.signal,
  );
  controller.abort(new DOMException("cancelled by test", "AbortError"));

  await assert.rejects(pending, (error) => error?.name === "AbortError");
  assert.equal(seenSignal, controller.signal);
});

test("does not start a request for an already-aborted signal", async () => {
  const controller = new AbortController();
  controller.abort();
  let called = false;

  await assert.rejects(
    fetchExecutionOutputs(async () => {
      called = true;
      return reply(populatedManifest);
    }, "run-1", controller.signal),
    (error) => error?.name === "AbortError",
  );
  assert.equal(called, false);
});

test("the parser returns a new output array while retaining server values", () => {
  const parsed = parseExecutionOutputsManifest(populatedManifest);

  assert.notEqual(parsed, populatedManifest);
  assert.notEqual(parsed.outputs, populatedManifest.outputs);
  assert.deepEqual(parsed, populatedManifest);
});
