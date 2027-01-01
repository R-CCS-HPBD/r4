import assert from "node:assert/strict";
import { test } from "node:test";

import { parseMediaPlayableResponse } from "../../src/media/playable.ts";
import { projectPlayableReview } from "../../src/media/review.ts";

const source = {
  bucket: "source bucket/?",
  key: "runs/source #1.mov",
};

test("verified playable lookup opens the returned derivative, not its source", () => {
  const result = parseMediaPlayableResponse({
    playable: true,
    status: "playable",
    derivative: {
      bucket: "derivative bucket/&?",
      key: "runs/wf 1/derivative #1?.mp4",
      content_type: "video/mp4",
    },
  });

  const review = projectPlayableReview(result, source, null, "/app/");

  assert.equal(review.kind, "playable");
  assert.equal(
    review.reviewUrl,
    "/app/media/review?bucket=derivative%20bucket%2F%26%3F&key=runs%2Fwf%201%2Fderivative%20%231%3F.mp4",
  );
  // No classic console beside the app: the link is not offered.
  assert.equal(projectPlayableReview(result, source).reviewUrl, null);
  for (const location of [
    source.bucket,
    source.key,
    encodeURIComponent(source.bucket),
    encodeURIComponent(source.key),
  ]) {
    assert.equal(review.reviewUrl.includes(location), false);
  }
});

test("an incomplete derivative location produces no review link", () => {
  for (const derivative of [
    { key: "runs/wf 1/derivative.mp4" },
    { bucket: "media-derivatives", key: "" },
  ]) {
    const review = projectPlayableReview({
      playable: true,
      status: "playable",
      derivative,
    }, source);

    assert.equal(review.kind, "playable");
    assert.equal(review.reviewUrl, null);
  }
});
