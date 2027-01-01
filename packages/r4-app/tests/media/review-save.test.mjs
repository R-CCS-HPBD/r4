import assert from "node:assert/strict";
import { test } from "bun:test";

import {
  buildMediaReviewKey,
  saveMediaReview,
} from "../../src/media/review-save.ts";

const savedAt = new Date("2026-12-31T12:34:56.789Z");
const input = {
  source: { bucket: "project-bucket", key: "runs/source.mov" },
  note: "  Motion is smooth; labels remain legible.  ",
  executionId: "execution-17",
  reviewer: "researcher",
  etag: "derivative-etag",
  serverAttested: true,
  candidate: {
    bucket: "derivative-bucket",
    key: "runs/derivative.mp4",
    content_type: "video/mp4",
    size: 42,
    etag: "derivative-etag",
    verification: { server_attested: true },
  },
};

function options(fetch) {
  return { fetch, now: () => new Date(savedAt) };
}

test("review save posts the classic JSONL record as a create-only multipart upload", async () => {
  let request;
  const result = await saveMediaReview(input, options(async (url, init) => {
    request = { url, init };
    return { status: 201 };
  }));

  assert.deepEqual(result, {
    status: "saved",
    key: "reviews/execution-17/researcher/2026-12-31T12:34:56.789Z.jsonl",
  });
  assert.equal(request.url, "/gw/files/upload");
  assert.equal(request.init.method, "POST");
  assert.equal(request.init.credentials, "same-origin");
  assert.deepEqual(request.init.headers, {});
  assert.equal(request.init.body.get("key"), result.key);
  assert.equal(request.init.body.get("bucket"), "project-bucket");
  assert.equal(request.init.body.get("purpose"), "reviews");
  assert.equal(request.init.body.get("create_only"), "true");
  const file = request.init.body.get("file");
  assert.equal(file.type, "application/x-ndjson");
  assert.equal(file.name, "2026-12-31T12:34:56.789Z.jsonl");
  const record = JSON.parse((await file.text()).trimEnd());
  assert.deepEqual(record, {
    schema_version: 1,
    note: input.note,
    execution_id: "execution-17",
    source: input.source,
    bucket: "derivative-bucket",
    key: "runs/derivative.mp4",
    etag: "derivative-etag",
    size: 42,
    sha256: null,
    manifest_sha256: null,
    media_source: "umrs_stream",
    content_hash_checked: "server_attested",
    server_attested: true,
    verification_status: "reviewed_server_attested",
    reviewer: "researcher",
    reviewed_at: "2026-12-31T12:34:56.789Z",
  });
  assert.equal((await file.text()).endsWith("\n"), true);
  assert.equal(buildMediaReviewKey(input, savedAt), result.key);
});

test("review save distinguishes conflict, HTTP error, and transport failure without retrying", async () => {
  let calls = 0;
  const conflict = await saveMediaReview(input, options(async () => {
    calls += 1;
    return { status: 409 };
  }));
  assert.deepEqual(conflict, { status: "conflict", key: buildMediaReviewKey(input, savedAt) });

  const httpError = await saveMediaReview(input, options(async () => {
    calls += 1;
    return { status: 503 };
  }));
  assert.equal(httpError.status, "error");
  assert.match(httpError.message, /HTTP 503/);

  const transportError = await saveMediaReview(input, options(async () => {
    calls += 1;
    throw new Error("network unavailable");
  }));
  assert.equal(transportError.status, "error");
  assert.match(transportError.message, /network unavailable/);
  assert.equal(calls, 3);
});
