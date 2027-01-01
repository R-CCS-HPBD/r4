// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { describe, expect, test } from "bun:test";
import { outputDownloadUrl, playbackReviewUrl } from "./media";

describe("playback review links", () => {
  test("builds the internal review route with encoded bucket and key parameters", () => {
    expect(playbackReviewUrl({
      bucket: "project output/?",
      key: "runs/wf 1/clip #1.mp4",
    })).toBe(
      "/media/review?bucket=project%20output%2F%3F&key=runs%2Fwf%201%2Fclip%20%231.mp4",
    );
  });

  test("does not invent a link when a candidate location is incomplete", () => {
    expect(playbackReviewUrl({ bucket: "project-output", key: null })).toBeNull();
    expect(playbackReviewUrl({ bucket: null, key: "runs/clip.mp4" })).toBeNull();
  });
});

describe("workflow output downloads", () => {
  test("builds a download route for a workflow output", () => {
    expect(outputDownloadUrl({
      bucket: "project output/?",
      key: "runs/wf 1/results #1.tsv",
    })).toBe(
      "/gw/files/download/runs/wf%201/results%20%231.tsv?bucket=project+output%2F%3F",
    );
  });
});
