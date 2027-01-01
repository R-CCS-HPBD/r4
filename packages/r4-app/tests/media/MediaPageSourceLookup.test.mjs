import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  projectExecutionOutputs,
  projectOutputSource,
} from "../../src/media/review.ts";

const pageSource = readFileSync(new URL("../../src/media/MediaPage.tsx", import.meta.url), "utf8");

const specialOutput = {
  step: "render source",
  bucket: "project output/?&=#%",
  key: "runs/a b/source #1?.mov",
};

test("source selection preserves a complete output location without constructing a URL", () => {
  const source = projectOutputSource(specialOutput);

  assert.deepEqual(source, {
    bucket: "project output/?&=#%",
    key: "runs/a b/source #1?.mov",
  });
  assert.equal(source.bucket, specialOutput.bucket);
  assert.equal(source.key, specialOutput.key);
  assert.equal("reviewUrl" in source, false);
  assert.equal("url" in source, false);
});

test("empty, blank, or incomplete output locations have no source selection", () => {
  const incompleteLocations = [
    {},
    { bucket: "", key: "runs/source.mov" },
    { bucket: "   ", key: "runs/source.mov" },
    { bucket: "project-output" },
    { bucket: "project-output", key: "" },
    { bucket: "project-output", key: " \t " },
    { key: "runs/source.mov" },
    { bucket: null, key: "runs/source.mov" },
    { bucket: "project-output", key: null },
  ];

  for (const output of incompleteLocations) {
    assert.equal(projectOutputSource(output), null);
  }
});

test("execution review projects each output source independently", () => {
  const review = projectExecutionOutputs({
    execution_id: "execution-1",
    execution_status: "succeeded",
    outputs_source: "run_record",
    outputs: [specialOutput, { step: "incomplete", bucket: "", key: "runs/other.mov" }],
  });

  assert.deepEqual(review.outputs[0].source, {
    bucket: specialOutput.bucket,
    key: specialOutput.key,
  });
  assert.equal(review.outputs[1].source, null);
});

test("Review source is an explicit per-output action wired to the existing lookup", () => {
  assert.match(pageSource, /const source = outputReview\.source;/);
  assert.match(
    pageSource,
    /\{source \? \(\s*<button type="button" onClick=\{\(\) => onReviewSource\(source\)\}>Review source<\/button>\s*\) : null\}/,
  );
  assert.match(pageSource, /<OutputsResult state=\{outputs\} onReviewSource=\{reviewOutputSource\} \/>/);
  assert.match(
    pageSource,
    /function reviewOutputSource\(source: SourceSelection\): void \{\s*setSourceBucket\(source\.bucket\);\s*setSourceKey\(source\.key\);\s*void loadPlayable\(source\.bucket, source\.key, outputs\.value\?\.executionId\);\s*\}/,
  );
  assert.match(
    pageSource,
    /await fetchMediaPlayable\(transport, sourceBucket, sourceKey, controller\.signal\)/,
  );
  assert.equal((pageSource.match(/await fetchMediaPlayable\(/g) ?? []).length, 1);
  assert.equal((pageSource.match(/void loadPlayable\(/g) ?? []).length, 3);
});

test("a later source action replaces the form and invalidates stale playable results", () => {
  assert.match(pageSource, /const request = \+\+playableRequest\.current;/);
  assert.match(pageSource, /playableController\.current\?\.abort\(\);/);
  assert.match(pageSource, /setPlayable\(\{ loading: true, value: null, error: null \}\);/);
  assert.equal((pageSource.match(/if \(request !== playableRequest\.current\) return;/g) ?? []).length, 1);
  assert.match(
    pageSource,
    /if \(request !== playableRequest\.current \|\| controller\.signal\.aborted\) return;/,
  );
});
