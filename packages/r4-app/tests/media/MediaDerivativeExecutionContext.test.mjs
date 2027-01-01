import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parseMediaPlayableResponse } from "../../src/media/playable.ts";
import {
  projectExecutionOutputs,
  projectPlayableReview,
} from "../../src/media/review.ts";

const pageSource = readFileSync(new URL("../../src/media/MediaPage.tsx", import.meta.url), "utf8");

const manifest = {
  execution_id: "run-123",
  execution_status: "succeeded",
  outputs_source: "run_record",
  outputs: [
    {
      step: "render",
      bucket: "source bucket & #",
      key: "runs/source #1 &.mov",
    },
  ],
};

const result = parseMediaPlayableResponse({
  playable: true,
  status: "playable",
  derivative: {
    bucket: "derivative bucket & #",
    key: "runs/run 123/derivative #1 &.mp4",
    content_type: "video/mp4",
  },
});

test("derivative review preserves the manifest execution id and encoded locations", () => {
  const execution = projectExecutionOutputs(manifest);
  const source = execution.outputs[0].source;
  assert.ok(source);

  const review = projectPlayableReview(result, source, execution.executionId, "/app/");

  assert.equal(review.kind, "playable");
  assert.equal(
    review.reviewUrl,
    "/app/media/review?bucket=derivative%20bucket%20%26%20%23&key=runs%2Frun%20123%2Fderivative%20%231%20%26.mp4&execution_id=run-123",
  );
  const url = new URL(review.reviewUrl, "https://example.invalid");
  assert.equal(url.searchParams.get("bucket"), "derivative bucket & #");
  assert.equal(url.searchParams.get("key"), "runs/run 123/derivative #1 &.mp4");
  assert.equal(url.searchParams.get("execution_id"), "run-123");
});

test("derivative review without execution context keeps the existing link shape", () => {
  const review = projectPlayableReview(result, {
    bucket: "source bucket & #",
    key: "runs/source #1 &.mov",
  }, null, "/app/");

  assert.equal(
    review.reviewUrl,
    "/app/media/review?bucket=derivative%20bucket%20%26%20%23&key=runs%2Frun%20123%2Fderivative%20%231%20%26.mp4",
  );
  const url = new URL(review.reviewUrl, "https://example.invalid");
  assert.equal(url.searchParams.has("execution_id"), false);
});

test("MediaPage threads only the loaded execution id into source derivative reviews", () => {
  assert.match(
    pageSource,
    /projectPlayableReview\(result, source, executionId, classicBase\)/,
  );
  assert.match(
    pageSource,
    /void loadPlayable\(source\.bucket, source\.key, outputs\.value\?\.executionId\)/,
  );
  assert.match(pageSource, /void loadPlayable\(sourceBucket, sourceKey\)/);
});

test("MediaPage does not attach a loaded execution id to tree source reviews", () => {
  assert.match(pageSource, /onSelect=\{reviewTreeSource\}/);
  assert.match(
    pageSource,
    /function reviewTreeSource\(source: SourceSelection\): void \{\s*setSourceBucket\(source\.bucket\);\s*setSourceKey\(source\.key\);\s*void loadPlayable\(source\.bucket, source\.key\);\s*\}/,
  );
});
