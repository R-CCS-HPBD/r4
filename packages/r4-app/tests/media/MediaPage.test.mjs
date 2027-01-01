import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parseRoute } from "../../src/lib/route.ts";
import { parseMediaPlayableResponse } from "../../src/media/playable.ts";
import {
  classicConsoleBase,
  mediaErrorMessage,
  playbackReviewUrl,
  projectExecutionOutputs,
  projectPlayableReview,
} from "../../src/media/review.ts";

const appSource = readFileSync(new URL("../../src/App.tsx", import.meta.url), "utf8");
const pageSource = readFileSync(new URL("../../src/media/MediaPage.tsx", import.meta.url), "utf8");
// 2027-01-01: the notice moved to its own file so that the media tree uses
// the same one (UX review 2026-12-30, D6).
const noticeSource = readFileSync(new URL("../../src/media/FailureNotice.tsx", import.meta.url), "utf8");

const source = {
  bucket: "project output/?",
  key: "runs/wf 1/source #1.mov",
};

const manifest = {
  execution_id: "wf/1 ?#%",
  execution_status: "succeeded",
  outputs_source: "run_record",
  outputs: [
    {
      step: "render",
      bucket: "project-output",
      key: "runs/wf 1/final.mov",
      size: 1234,
      provenance: { sha256: "abc123", source_kind: "run" },
      evidence_keys: ["runs/wf 1/final.mov"],
      playback_candidates: [
        { bucket: "project output/?", key: source.key, kind: "video/mp4", server_only: "retained" },
      ],
    },
    {
      step: "report",
      bucket: "project-output",
      key: "runs/wf 1/report.json",
      playback_candidates: [],
    },
  ],
};

test("the existing media route renders MediaPage instead of falling through to Home", () => {
  assert.deepEqual(parseRoute("/app/next/media", "/app/next/"), { page: "media" });
  assert.match(appSource, /import \{ MediaPage \} from "\.\/media\/MediaPage";/);
  assert.match(
    appSource,
    /if \(props\.route\.page === "media"\) \{\s*return <MediaPage env=\{props\.env\} session=\{props\.session\} executionId=\{props\.route\.executionId\} \/>;/,
  );
  assert.match(pageSource, /<h1>Media review<\/h1>/);
  assert.match(pageSource, /<OutputsResult/);
  assert.match(pageSource, /<PlayableLookupResult/);
});

test("MediaPage uses the scoped session and both prerequisite same-origin clients", () => {
  assert.match(pageSource, /const transport = fetchOverride \?\? env\.fetch;/);
  assert.match(pageSource, /fetchExecutionOutputs\(transport, executionId, controller\.signal\)/);
  assert.match(pageSource, /fetchMediaPlayable\(transport, sourceBucket, sourceKey, controller\.signal\)/);
  assert.match(pageSource, /htmlFor="r4-media-execution-id"/);
  assert.match(pageSource, /htmlFor="r4-media-source-bucket"/);
  assert.match(pageSource, /htmlFor="r4-media-source-key"/);
  assert.doesNotMatch(pageSource, /dangerouslySetInnerHTML/);
});

test("outputs projection retains execution status, metadata, and only returned candidates", () => {
  const review = projectExecutionOutputs(manifest, "/app/");

  assert.equal(review.executionId, manifest.execution_id);
  assert.equal(review.executionStatus, "succeeded");
  assert.equal(review.outputsSource, "run_record");
  assert.equal(review.outputs.length, 2);
  assert.match(review.outputs[0].metadata, /"step": "render"/);
  assert.match(review.outputs[0].metadata, /"sha256": "abc123"/);
  assert.match(review.outputs[0].metadata, /"size": 1234/);
  assert.equal(review.outputs[0].candidates.length, 1);
  assert.equal(review.outputs[1].candidates.length, 0);
  assert.match(review.outputs[0].candidates[0].metadata, /"server_only": "retained"/);
  assert.equal(
    review.outputs[0].candidates[0].reviewUrl,
    "/app/media/review?bucket=project%20output%2F%3F&key=runs%2Fwf%201%2Fsource%20%231.mov&execution_id=wf%2F1%20%3F%23%25",
  );
  assert.equal(review.outputs[0].candidates[0].complete, true);
  // Without a classic console beside the app, no review link is offered.
  assert.equal(projectExecutionOutputs(manifest).outputs[0].candidates[0].reviewUrl, null);
});

// UX review 2026-12-30, web-next-rubric-33 (decision D10): the review page
// is the classic console's, under its deployed base; the site root has none.
test("the classic console base is derived from where the app is served", () => {
  assert.equal(classicConsoleBase("/app/next/"), "/app/");
  assert.equal(classicConsoleBase("/r4/app/next/"), "/r4/app/");
  assert.equal(classicConsoleBase("/app/"), null);
  assert.equal(classicConsoleBase("/"), null);
  assert.equal(classicConsoleBase(undefined), null);
});

test("a review link is never root-relative and is not offered without a classic console", () => {
  const url = playbackReviewUrl(source, "wf-1", classicConsoleBase("/app/next/"));
  assert.equal(
    url,
    "/app/media/review?bucket=project%20output%2F%3F&key=runs%2Fwf%201%2Fsource%20%231.mov&execution_id=wf-1",
  );
  assert.equal(playbackReviewUrl(source, "wf-1", classicConsoleBase("/app/")), null);
  assert.equal(playbackReviewUrl(source, "wf-1"), null);
  assert.doesNotMatch(String(url), /^\/media\//);
});

test("output metadata is closed until asked for and the classic link says it leaves the app", () => {
  assert.match(pageSource, /<details>\s*<summary>Server-provided output metadata<\/summary>/);
  assert.doesNotMatch(pageSource, /<details open>\s*<summary>Server-provided output metadata/);
  assert.match(pageSource, /in the classic console \(opens a new tab\)/);
  assert.match(pageSource, /target="_blank" rel="noopener noreferrer"/);
});

test("arriving with a run id loads its outputs without retyping it", () => {
  assert.match(pageSource, /useState\(arrivalId \?\? ""\)/);
  assert.match(pageSource, /if \(arrivalId\) void loadOutputs\(arrivalId\);/);
});

test("empty outputs and failed loads have explicit accessible states", () => {
  const empty = projectExecutionOutputs({
    execution_id: "empty-run",
    execution_status: "succeeded",
    outputs_source: "run_record",
    outputs: [],
  });
  assert.deepEqual(empty.outputs, []);
  assert.match(pageSource, /role="status">No outputs were returned for this execution\./);
  assert.match(noticeSource, /<p role="alert">\{state\.error\}<\/p>/);
  assert.match(pageSource, /<section aria-label="Execution outputs"[^]*?<FailureNotice state=\{state\} \/>/);
  assert.doesNotMatch(pageSource, /could not be loaded: \{state\.error\}/);
  assert.match(pageSource, /role="status">Loading workflow outputs…/);
  assert.equal(mediaErrorMessage(new Error("gateway unavailable"), "fallback"), "gateway unavailable");
  assert.equal(mediaErrorMessage("unknown", "fallback"), "fallback");
});

test("review links are same-origin and incomplete locations never invent one", () => {
  assert.equal(
    playbackReviewUrl(source, null, "/app/"),
    "/app/media/review?bucket=project%20output%2F%3F&key=runs%2Fwf%201%2Fsource%20%231.mov",
  );
  assert.equal(playbackReviewUrl({ bucket: null, key: source.key }, null, "/app/"), null);
  assert.equal(playbackReviewUrl({ bucket: source.bucket, key: "" }, null, "/app/"), null);

  const review = projectExecutionOutputs({
    ...manifest,
    outputs: [{
      ...manifest.outputs[0],
      playback_candidates: [{ bucket: null, key: "returned-key.mp4", kind: "video/mp4" }],
    }],
  }, "/app/");
  assert.equal(review.outputs[0].candidates.length, 1);
  assert.equal(review.outputs[0].candidates[0].reviewUrl, null);
  assert.equal(review.outputs[0].candidates[0].complete, false);
  assert.match(pageSource, /Review unavailable/);
});

test("a playable lookup shows verified derivative metadata and a derivative review link", () => {
  const derivative = {
    bucket: "project-output",
    key: "runs/server-returned/derivative.mp4",
    content_type: "video/mp4",
    etag: "derivative-etag",
    size: 456,
    sha256: "b".repeat(64),
  };
  const review = projectPlayableReview({
    playable: true,
    status: "playable",
    derivative,
    verification: { server_attested: true, manifest_sha256: "d".repeat(64) },
  }, source, null, "/app/");

  assert.equal(review.kind, "playable");
  assert.deepEqual(review.derivative, derivative);
  assert.match(review.derivativeMetadata, /"content_type": "video\/mp4"/);
  assert.match(review.verificationMetadata, /"server_attested": true/);
  assert.equal(review.reviewUrl, playbackReviewUrl(derivative, null, "/app/"));
  assert.notEqual(review.reviewUrl, playbackReviewUrl(source, null, "/app/"));
  assert.match(review.reviewUrl, /^\/app\/media\/review\?/);
  assert.match(review.reviewUrl, /derivative\.mp4/);
  assert.match(pageSource, /aria-label="Verified playable derivative"/);
  assert.match(pageSource, /<ClassicReviewLink href=\{review\.reviewUrl\} label="Review derivative" \/>/);
});

test("not-playable answers retain their reason and expose no link", () => {
  const review = projectPlayableReview({
    playable: false,
    status: "not_playable",
    reason: "No verified browser codec is available.",
    reason_code: "no_playable_copy",
  }, source);

  assert.deepEqual(review, {
    kind: "not-playable",
    reason: "No verified browser codec is available.",
    reasonCode: "no_playable_copy",
  });
  assert.equal("reviewUrl" in review, false);
  assert.match(pageSource, /<p>Not playable: \{review\.reason\}<\/p>/);
});

test("not-playable answers without a reason use an explicit fallback", () => {
  const review = projectPlayableReview({ playable: false, status: "not_playable" }, source);
  assert.equal(review.reason, "No server-verified playable derivative is available.");
  assert.equal(review.reasonCode, null);
});

test("malformed playable responses surface an error and never produce a review link", () => {
  let review = null;
  let error = null;
  try {
    review = projectPlayableReview(parseMediaPlayableResponse({
      playable: true,
      status: "playable",
    }), source);
  } catch (thrown) {
    error = thrown;
  }

  assert.match(mediaErrorMessage(error, "fallback"), /malformed response: response has no derivative key/);
  assert.equal(review, null);
  assert.match(pageSource, /<section aria-label="Playable lookup result"[^]*?<FailureNotice state=\{state\} \/>/);
});
