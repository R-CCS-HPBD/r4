// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { describe, expect, test } from "bun:test";
import {
  applyWorkflowSelection,
  type WorkflowSelectionDeclaration,
} from "./workflowSelection";

describe("workflow selection parameters", () => {
  test("maps selected object refs into the declared workflow parameter", () => {
    const parameters = {
      project: "seismic-review",
      threads: 4,
      options: { notify: true },
    };
    const selection: WorkflowSelectionDeclaration = {
      param: "videos",
      accept: [".mp4", ".mov"],
      max_items: 3,
    };
    const selectedRefs = [
      "s3://project-media/camera-one/intro.MP4",
      "s3://project-media/camera-two/intro.mov",
    ];
    const originalParameters = structuredClone(parameters);
    const originalSelection = structuredClone(selection);
    const originalRefs = [...selectedRefs];

    const result = applyWorkflowSelection(parameters, selection, selectedRefs);

    expect(result).toEqual({
      ...parameters,
      videos: selectedRefs,
    });
    expect(result).not.toBe(parameters);
    expect(result.videos).not.toBe(selectedRefs);
    expect(result.options).toBe(parameters.options);
    expect(parameters).toEqual(originalParameters);
    expect(selection).toEqual(originalSelection);
    expect(selectedRefs).toEqual(originalRefs);
  });

  test("maps an explicit frozen selection digest beside selected refs", () => {
    const digest = `sha256:${"0123456789abcdef".repeat(4)}`;
    const parameters = { project: "seismic-review" };
    const selection: WorkflowSelectionDeclaration = { param: "videos", form: "refs" };
    const refs = ["s3://project-media/camera-one/intro.mp4"];

    const result = applyWorkflowSelection(parameters, selection, refs, undefined, digest);

    expect(result).toEqual({
      project: "seismic-review",
      videos: { refs, selection_digest: digest },
    });
    expect(parameters).toEqual({ project: "seismic-review" });
    expect(applyWorkflowSelection(
      parameters,
      { param: "clips", form: "stems" },
      refs,
      undefined,
      digest,
    )).toEqual({
      project: "seismic-review",
      clips: { refs, selection_digest: digest },
    });
  });

  test("rejects invalid explicit selection digests before mapping", () => {
    const digest = `sha256:${"0123456789abcdef".repeat(4)}`;
    const otherDigest = `sha256:${"fedcba9876543210".repeat(4)}`;
    const parameters = { project: "seismic-review" };
    const refs = ["s3://project-media/camera-one/intro.mp4"];
    const selection: WorkflowSelectionDeclaration = { param: "videos" };

    expect(() => applyWorkflowSelection(parameters, selection, refs, undefined, "sha256:bad"))
      .toThrow("selection.selection_digest must be sha256");
    expect(() => applyWorkflowSelection(parameters, selection, [], undefined, digest))
      .toThrow("requires selected refs");
    expect(() => applyWorkflowSelection(parameters, selection, [], "batch-123", digest))
      .toThrow("cannot be combined with an input batch");
    expect(() => applyWorkflowSelection(
      parameters,
      { ...selection, selection_digest: otherDigest },
      refs,
      undefined,
      digest,
    )).toThrow("does not match the registered selection.selection_digest");
    expect(parameters).toEqual({ project: "seismic-review" });
  });

  test("maps a durable input batch into the declared workflow parameter", () => {
    const parameters = { project: "seismic-review" };
    const selection: WorkflowSelectionDeclaration = {
      param: "videos",
      form: "stems",
    };

    const result = applyWorkflowSelection(parameters, selection, [], "batch-123");

    expect(result).toEqual({
      project: "seismic-review",
      videos: { input_batch: "batch-123" },
    });
    expect(parameters).toEqual({ project: "seismic-review" });
    expect(() => applyWorkflowSelection(
      parameters,
      selection,
      ["s3://project-media/camera-one/intro.mp4"],
      "batch-123",
    )).toThrow("Use only one of selected refs and input batch.");
    expect(applyWorkflowSelection(parameters, selection, [], "  "))
      .toEqual({ project: "seismic-review", videos: [] });
  });

  test("sends the refs of a stems workflow and rejects duplicate stems", () => {
    const parameters = { project: "seismic-review" };
    const selection: WorkflowSelectionDeclaration = {
      param: "videos",
      form: "stems",
      accept: [".mp4", ".mov"],
      max_items: 3,
    };
    const selectedRefs = [
      "s3://project-media/camera-one/intro.mp4",
      "s3://project-media/camera-two/intro.final.mp4",
    ];
    const originalParameters = structuredClone(parameters);
    const originalSelection = structuredClone(selection);
    const originalRefs = [...selectedRefs];

    const result = applyWorkflowSelection(parameters, selection, selectedRefs);

    expect(result).toEqual({
      project: "seismic-review",
      videos: selectedRefs,
    });
    expect(result.videos).not.toBe(selectedRefs);
    expect(() => applyWorkflowSelection(parameters, selection, [
      "s3://project-media/camera-one/intro.mp4",
      "s3://project-media/camera-two/intro.mov",
    ])).toThrow("selection.stem_collision");
    expect(parameters).toEqual(originalParameters);
    expect(selection).toEqual(originalSelection);
    expect(selectedRefs).toEqual(originalRefs);
  });

  test("rejects a selected ref outside the declaration's accept list", () => {
    const parameters = { project: "seismic-review" };
    const selection: WorkflowSelectionDeclaration = {
      param: "videos",
      accept: [".mp4"],
    };

    expect(() => applyWorkflowSelection(
      parameters,
      selection,
      ["s3://project-media/camera-one/notes.txt"],
    )).toThrow("selected object extension is not accepted; allowed: .mp4");
    expect(parameters).toEqual({ project: "seismic-review" });
  });

  test("rejects a selection above max_items, which bounds one run of a chunked one", () => {
    const parameters = { project: "seismic-review" };
    const selection: WorkflowSelectionDeclaration = {
      param: "videos",
      accept: [".mp4"],
      max_items: 1,
    };

    expect(() => applyWorkflowSelection(
      parameters,
      selection,
      [
        "s3://project-media/camera-one/intro.mp4",
        "s3://project-media/camera-two/intro.mp4",
      ],
    )).toThrow("selection has 2 items; max_items is 1");
    const chunked = { ...selection, mode: "chunked" };
    const refs = ["s3://project-media/one.mp4", "s3://project-media/two.mp4"];
    expect(applyWorkflowSelection(parameters, chunked, refs).videos).toEqual(refs);
    expect(parameters).toEqual({ project: "seismic-review" });
  });

  test("rejects malformed selection declarations without changing their input", () => {
    const parameters = { project: "seismic-review" };
    const refs = ["s3://project-media/camera-one/intro.mp4"];

    expect(() => applyWorkflowSelection(parameters, { param: " " }, refs))
      .toThrow("selection.param must be a non-empty string");
    expect(() => applyWorkflowSelection(
      parameters,
      { param: "videos", accept: ["mp4"] },
      refs,
    )).toThrow("selection.accept must be a list of extensions such as '.mp4'");
    expect(() => applyWorkflowSelection(
      parameters,
      { param: "videos", max_items: 0 },
      refs,
    )).toThrow("selection.max_items must be a positive integer");
    expect(parameters).toEqual({ project: "seismic-review" });
    expect(refs).toEqual(["s3://project-media/camera-one/intro.mp4"]);
  });
});
