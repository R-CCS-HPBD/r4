// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { ExecutionOutputsManifest } from "./media";
import { OutputsPane } from "../views/Media";
import { ReviewContent } from "../views/MediaReview";

const derivative = {
  bucket: "project-output",
  key: "derivatives/run-1/clip.mp4",
  content_type: "video/mp4",
};

const playableState = {
  kind: "playable" as const,
  derivative,
  url: "/media/review?bucket=project-output&key=derivatives%2Frun-1%2Fclip.mp4",
};

describe("media review execution context", () => {
  it("propagates the run execution id to output and playback review links", () => {
    const manifest: ExecutionOutputsManifest = {
      execution_id: "run/execution 1?#",
      execution_status: "succeeded",
      outputs_source: "run_record",
      outputs: [{
        step: "render",
        bucket: "project-output",
        key: "runs/run-1/clip.mp4",
        playback_candidates: [{
          bucket: "project-output",
          key: "derivatives/run-1/clip.mp4",
          kind: "video",
        }],
      }],
    };

    const markup = renderToStaticMarkup(
      createElement(MemoryRouter, null, createElement(OutputsPane, { manifest })),
    );

    expect(markup.match(/execution_id=/g)).toHaveLength(2);
    expect(markup).toContain("execution_id=run%2Fexecution%201%3F%23");
  });

  it("shows the execution id on a review opened from a run", () => {
    const markup = renderToStaticMarkup(createElement(ReviewContent, {
      state: playableState,
      requestedSource: {
        bucket: "project-output",
        key: "runs/run-1/clip.mp4",
        executionId: "run/execution 1?#",
      },
    }));

    expect(markup).toContain("Run id");
    expect(markup).toContain("run/execution 1?#");
  });

  it("keeps bucket/key-only review rendering backward compatible", () => {
    const markup = renderToStaticMarkup(createElement(ReviewContent, {
      state: playableState,
      requestedSource: {
        bucket: "project-output",
        key: "runs/run-1/clip.mp4",
      },
    }));

    expect(markup).toContain("Requested source");
    expect(markup).toContain("project-output");
    expect(markup).toContain("runs/run-1/clip.mp4");
    expect(markup).not.toContain("Run id");
  });
});
