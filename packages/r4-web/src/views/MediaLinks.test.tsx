// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { ExecutionOutput } from "../companion/media";
import { OutputRow, PlaybackCandidateLinks, ProjectTreeResults } from "./Media";

/** The console as deployed: every route lives under /app/. */
function underApp(children: ReactNode): string {
  return renderToStaticMarkup(
    <MemoryRouter basename="/app" initialEntries={["/app/media"]}>{children}</MemoryRouter>,
  );
}

function reviewLinks(markup: string): string[] {
  return [...markup.matchAll(/<a[^>]*href="([^"]*media\/review[^"]*)"/g)].map((match) =>
    (match[1] ?? "").replaceAll("&amp;", "&"));
}

const output: ExecutionOutput = {
  step: "produce",
  bucket: "scientist.default.fixture-output",
  key: "runs/wf-fixture00001/produce/produced.txt",
  playback_candidates: [{ bucket: "scientist.default.fixture-output", key: "runs/wf-fixture00001/clip.mp4" }],
};

describe("review links inside the deployed console (/app/)", () => {
  test("an output row and its playback copy open the review under /app/", () => {
    const markup = underApp(
      <table><tbody><OutputRow output={output} executionId="wf-fixture00001" /></tbody></table>,
    );

    expect(reviewLinks(markup)).toEqual([
      "/app/media/review?bucket=scientist.default.fixture-output" +
        "&key=runs%2Fwf-fixture00001%2Fproduce%2Fproduced.txt&execution_id=wf-fixture00001",
      "/app/media/review?bucket=scientist.default.fixture-output" +
        "&key=runs%2Fwf-fixture00001%2Fclip.mp4&execution_id=wf-fixture00001",
    ]);
  });

  test("a playback candidate link alone is under /app/", () => {
    const markup = underApp(
      <PlaybackCandidateLinks candidates={[{ bucket: "b", key: "clip.mp4", kind: "video/mp4" }]} />,
    );

    expect(reviewLinks(markup)).toEqual(["/app/media/review?bucket=b&key=clip.mp4"]);
  });

  test("project bucket objects open the review under /app/", () => {
    const markup = underApp(
      <ProjectTreeResults
        tree={{ bucket: "b", prefix: "runs/", prefixes: [], objects: [{ key: "runs/a.mov", size: 1 }] }}
        onOpenPrefix={() => {}}
      />,
    );

    expect(reviewLinks(markup)).toEqual(["/app/media/review?bucket=b&key=runs%2Fa.mov"]);
  });
});
