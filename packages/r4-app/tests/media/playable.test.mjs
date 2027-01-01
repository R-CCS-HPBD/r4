import assert from "node:assert/strict";
import { test } from "node:test";

import { fetchMediaPlayable, parseMediaPlayableResponse } from "../../src/media/playable.ts";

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

const original = {
  bucket: "project-output",
  key: "runs/run 1/a+b&c?.mov",
  content_type: "video/quicktime",
  etag: "original-etag",
  size: 1234,
  sha256: "a".repeat(64),
  verification: { server_attested: true, manifest_sha256: null },
};

const derivative = {
  bucket: "project-output",
  key: "runs/run 1/a+b&c?.mp4",
  content_type: "video/mp4",
  etag: "derivative-etag",
  size: 456,
  sha256: "b".repeat(64),
  verification: { server_attested: true, manifest_sha256: "d".repeat(64) },
  codecs: ["avc1.640028", "mp4a.40.2"],
};

const playablePayload = {
  playable: true,
  status: "playable",
  original,
  derivative,
  server_metadata: { request_id: "req-1", verified_by: "umrs" },
};

test("uses only the authenticated same-origin playable route with encoded identities", async () => {
  const calls = [];
  const payload = {
    ...playablePayload,
    original: { ...original, bucket: "project output&west" },
  };
  const result = await fetchMediaPlayable(
    fetchReply(payload, calls),
    "project output&west",
    original.key,
  );

  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "/gw/media/playable?bucket=project+output%26west&key=runs%2Frun+1%2Fa%2Bb%26c%3F.mov",
  );
  assert.deepEqual(calls[0].init, {
    method: "GET",
    headers: { accept: "application/json" },
    credentials: "same-origin",
  });
  assert.equal(result.playable, true);
  assert.deepEqual(result.original, payload.original);
  assert.deepEqual(result.derivative, derivative);
  assert.deepEqual(result.server_metadata, playablePayload.server_metadata);
  assert.deepEqual(result.original.verification, original.verification);
  assert.deepEqual(result.derivative.verification, derivative.verification);
});

test("rejects a playable original for another source", async () => {
  const calls = [];
  const payload = {
    ...playablePayload,
    original: { ...original, key: "runs/run 1/another-source.mov" },
  };

  await assert.rejects(
    fetchMediaPlayable(fetchReply(payload, calls), original.bucket, original.key),
    /Media playable lookup failed: response original does not match the requested source\./,
  );
  assert.equal(calls.length, 1);
});

test("retains a not-playable reason and never exposes an unverified derivative", async () => {
  const payload = {
    playable: false,
    status: "not_playable",
    reason: "No verified browser-playable derivative is stored.",
    reason_code: "no_verified_derivative",
    original,
    derivative: { key: "unverified.mp4", verification: { server_attested: false } },
    server_metadata: { request_id: "req-2" },
  };
  const calls = [];

  const result = await fetchMediaPlayable(fetchReply(payload, calls), "project-output", original.key);

  assert.equal(result.playable, false);
  assert.equal(result.reason, payload.reason);
  assert.equal(result.reason_code, payload.reason_code);
  assert.deepEqual(result.original, original);
  assert.deepEqual(result.server_metadata, payload.server_metadata);
  assert.equal(Object.hasOwn(result, "derivative"), false);
});

test("accepts a reason-only not-playable reply without inventing an original or derivative", async () => {
  const payload = {
    playable: false,
    status: "not_playable",
    reason: "The source object is unavailable.",
    reason_code: "source_unavailable",
  };

  const result = await fetchMediaPlayable(fetchReply(payload, []), "project-output", "missing.mov");

  assert.deepEqual(result, payload);
  assert.equal(Object.hasOwn(result, "original"), false);
  assert.equal(Object.hasOwn(result, "derivative"), false);
});

test("does not copy derivative verification onto an original without its own", async () => {
  const { verification: _originalVerification, ...originalWithoutVerification } = original;
  const { verification: _derivativeVerification, ...derivativeWithoutVerification } = derivative;
  const payload = {
    playable: true,
    original: originalWithoutVerification,
    derivative: derivativeWithoutVerification,
    verification: { server_attested: true, manifest_sha256: "derivative-manifest" },
  };

  const result = await fetchMediaPlayable(fetchReply(payload, []), "project-output", original.key);

  assert.equal(Object.hasOwn(result.original, "verification"), false);
  assert.deepEqual(result.derivative.verification, payload.verification);
});

test("accepts the legacy flat playable shape only when the server supplies its key", async () => {
  const payload = {
    playable: true,
    key: derivative.key,
    bucket: derivative.bucket,
    content_type: derivative.content_type,
    verification: derivative.verification,
  };

  const result = await fetchMediaPlayable(fetchReply(payload, []), "project-output", original.key);

  assert.equal(result.derivative.key, derivative.key);
  assert.deepEqual(result.derivative.verification, derivative.verification);
  assert.equal(Object.hasOwn(result, "original"), false);
});

test("rejects malformed replies and missing or invalid identities", async () => {
  const malformed = [
    null,
    [],
    "playable",
    {},
    { playable: "true" },
    { status: "unknown" },
    { playable: true, status: "not_playable", derivative },
    { playable: true },
    { playable: true, derivative: null },
    { playable: true, derivative: { key: "" } },
    { playable: true, derivative: { key: 42 } },
    { playable: true, derivative, original: { key: "" } },
    { playable: true, derivative: { key: "copy.mp4", size: "large" } },
    { playable: true, derivative: { key: "copy.mp4", verification: { server_attested: "yes" } } },
    { playable: false, reason: 42 },
  ];

  for (const payload of malformed) {
    await assert.rejects(
      fetchMediaPlayable(fetchReply(payload, []), "project-output", original.key),
      /malformed response/,
      `expected rejection for ${JSON.stringify(payload)}`,
    );
  }
});

test("rejects empty identities before starting a request", async () => {
  for (const [bucket, key] of [["", "source.mov"], ["bucket", ""], [null, "source.mov"]]) {
    let called = false;
    await assert.rejects(
      fetchMediaPlayable(async () => {
        called = true;
        return reply(playablePayload);
      }, bucket, key),
      /requires non-empty bucket and key/,
    );
    assert.equal(called, false);
  }
});

test("rejects a successful response whose body is not JSON", async () => {
  await assert.rejects(
    fetchMediaPlayable(fetchReply("{not-json}", []), "project-output", original.key),
    /malformed response: invalid JSON/,
  );
});

test("rejects HTTP errors without parsing an error body as a result", async () => {
  for (const status of [400, 401, 404, 500]) {
    const calls = [];
    await assert.rejects(
      fetchMediaPlayable(fetchReply({ detail: "owner refused the lookup" }, calls, status), "project-output", original.key),
      new RegExp(`Media playable lookup failed: ${status}`),
    );
    assert.equal(calls.length, 1);
  }
});

test("forwards cancellation and rejects with the transport abort", async () => {
  const controller = new AbortController();
  const abortError = new Error("lookup aborted");
  abortError.name = "AbortError";
  let seenSignal;

  const pending = fetchMediaPlayable((_url, init) => new Promise((_resolve, reject) => {
    seenSignal = init.signal;
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
  }), "project-output", original.key, controller.signal);
  controller.abort(abortError);

  await assert.rejects(pending, (error) => error === abortError);
  assert.equal(seenSignal, controller.signal);
  assert.equal(seenSignal.aborted, true);
});

test("does not start a request for an already-aborted signal", async () => {
  const controller = new AbortController();
  controller.abort();
  let called = false;

  await assert.rejects(
    fetchMediaPlayable(async () => {
      called = true;
      return reply(playablePayload);
    }, "project-output", original.key, controller.signal),
    (error) => error?.name === "AbortError",
  );
  assert.equal(called, false);
});

test("the parser retains server values without returning the input object", () => {
  const parsed = parseMediaPlayableResponse(playablePayload);

  assert.notEqual(parsed, playablePayload);
  assert.deepEqual(parsed, playablePayload);
});
