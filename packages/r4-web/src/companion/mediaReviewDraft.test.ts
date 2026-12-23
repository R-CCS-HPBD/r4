// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { describe, expect, it } from "bun:test";

import {
  loadMediaReviewDraft,
  saveMediaReviewDraft,
  type MediaReviewDraftStorage,
} from "./mediaReviewDraft";

function memoryStorage(): MediaReviewDraftStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

describe("media review drafts", () => {
  it("restores a saved note for the same source", () => {
    const storage = memoryStorage();
    const source = { bucket: "project-output", key: "runs/run-1/source.mp4" };

    expect(saveMediaReviewDraft(source, "Check the second frame.", storage))
      .toEqual({ status: "saved" });
    expect(loadMediaReviewDraft(source, storage)).toEqual({
      status: "ready",
      note: "Check the second frame.",
      executionId: null,
    });
  });

  it("preserves execution provenance across reloads", () => {
    const storage = memoryStorage();
    const source = { bucket: "project-output", key: "runs/run-1/source.mp4" };

    expect(saveMediaReviewDraft(source, "Check the second frame.", "execution-123", storage))
      .toEqual({ status: "saved" });
    expect(loadMediaReviewDraft(source, storage)).toEqual({
      status: "ready",
      note: "Check the second frame.",
      executionId: "execution-123",
    });

    const legacyStorage = memoryStorage();
    legacyStorage.setItem(
      `r4.media-review-draft:${JSON.stringify([source.bucket, source.key])}`,
      "Legacy note-only draft",
    );
    expect(loadMediaReviewDraft(source, legacyStorage)).toEqual({
      status: "ready",
      note: "Legacy note-only draft",
      executionId: null,
    });
  });

  it("isolates drafts by execution identity", () => {
    const storage = memoryStorage();
    const source = { bucket: "project-output", key: "runs/shared/source.mp4" };

    expect(saveMediaReviewDraft(source, "First run note", "execution-1", storage))
      .toEqual({ status: "saved" });
    expect(saveMediaReviewDraft(source, "Second run note", "execution-2", storage))
      .toEqual({ status: "saved" });

    expect(loadMediaReviewDraft(source, "execution-1", storage)).toEqual({
      status: "ready",
      note: "First run note",
      executionId: "execution-1",
    });
    expect(loadMediaReviewDraft(source, "execution-2", storage)).toEqual({
      status: "ready",
      note: "Second run note",
      executionId: "execution-2",
    });
    expect(loadMediaReviewDraft(source, "execution-unknown", storage)).toEqual({
      status: "ready",
      note: "",
      executionId: null,
    });
  });

  it("isolates notes by both source bucket and key", () => {
    const storage = memoryStorage();
    const source = { bucket: "project-output", key: "runs/run-1/source.mp4" };
    const differentKey = { ...source, key: "runs/run-2/source.mp4" };
    const differentBucket = { ...source, bucket: "other-output" };

    saveMediaReviewDraft(source, "Run one notes", storage);
    saveMediaReviewDraft(differentKey, "Run two notes", storage);

    expect(loadMediaReviewDraft(source, storage).note).toBe("Run one notes");
    expect(loadMediaReviewDraft(differentKey, storage).note).toBe("Run two notes");
    expect(loadMediaReviewDraft(differentBucket, storage)).toEqual({
      status: "ready",
      note: "",
      executionId: null,
    });
  });

  it("loads a note-only JSON draft without inventing execution provenance", () => {
    const storage = memoryStorage();
    const source = { bucket: "project-output", key: "runs/run-1/source.mp4" };
    expect(saveMediaReviewDraft(source, "No execution context", storage))
      .toEqual({ status: "saved" });
    expect(storage.getItem(`r4.media-review-draft:${JSON.stringify([source.bucket, source.key])}`))
      .toBe(JSON.stringify({ note: "No execution context" }));
    storage.setItem(
      `r4.media-review-draft:${JSON.stringify([source.bucket, source.key])}`,
      JSON.stringify({ note: "Legacy structured note" }),
    );

    expect(loadMediaReviewDraft(source, storage)).toEqual({
      status: "ready",
      note: "Legacy structured note",
      executionId: null,
    });
  });

  it("treats malformed JSON drafts as unavailable without throwing", () => {
    const storage = memoryStorage();
    const source = { bucket: "project-output", key: "runs/run-1/source.mp4" };
    storage.setItem(
      `r4.media-review-draft:${JSON.stringify([source.bucket, source.key])}`,
      JSON.stringify({ note: 42 }),
    );

    expect(loadMediaReviewDraft(source, storage)).toEqual({
      status: "unavailable",
      note: "",
      executionId: null,
    });
  });

  it("restores legacy raw notes that begin with a brace", () => {
    const storage = memoryStorage();
    const source = { bucket: "project-output", key: "runs/run-1/source.mp4" };
    storage.setItem(
      `r4.media-review-draft:${JSON.stringify([source.bucket, source.key])}`,
      "{malformed",
    );

    expect(loadMediaReviewDraft(source, storage)).toEqual({
      status: "ready",
      note: "{malformed",
      executionId: null,
    });
  });

  it("keeps exact source identities distinct when they contain separators", () => {
    const storage = memoryStorage();
    const first = { bucket: "bucket:[\"key\"", key: "runs/clip.mp4" };
    const second = { bucket: "bucket:", key: "[\"key\",runs/clip.mp4" };

    saveMediaReviewDraft(first, "First source", storage);

    expect(loadMediaReviewDraft(second, storage).note).toBe("");
    expect(loadMediaReviewDraft(first, storage).note).toBe("First source");
  });

  it("reports storage failures without throwing or discarding the requested save", () => {
    const source = { bucket: "project-output", key: "runs/run-1/source.mp4" };
    const storage: MediaReviewDraftStorage = {
      getItem: () => { throw new Error("storage denied"); },
      setItem: () => { throw new Error("quota exceeded"); },
    };

    expect(loadMediaReviewDraft(source, storage)).toEqual({
      status: "unavailable",
      note: "",
      executionId: null,
    });
    expect(saveMediaReviewDraft(source, "Keep this note on screen", storage))
      .toEqual({ status: "unavailable" });
  });
});
