// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { describe, expect, it, mock } from "bun:test";

import {
  loadMediaReviewDraft,
  saveMediaReviewDraft,
  type MediaReviewDraftStorage,
} from "./mediaReviewDraft";
import {
  buildMediaReviewKey,
  saveMediaReview,
  type MediaReviewSaveInput,
} from "./mediaReviewSave";
import {
  listMediaReviewHistory,
  parseMediaReviewJsonl,
} from "./mediaReviewHistory";

const savedAt = new Date("2026-01-02T03:04:05.678Z");
const input: MediaReviewSaveInput = {
  source: { bucket: "project-output", key: "runs/run-1/source.mp4" },
  note: "Check the second frame.",
  executionId: "execution/1",
  reviewer: "alice@example",
  etag: '"source-etag"',
  serverAttested: true,
};

function memoryStorage(): MediaReviewDraftStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

describe("media review server saves", () => {
  it("normalizes execution id in the saved record and key", async () => {
    let uploaded: FormData | undefined;
    const saveFetch = mock(async (_path: string, init?: RequestInit) => {
      uploaded = init?.body as FormData;
      return new Response("{}", { status: 201 });
    });
    const result = await saveMediaReview(
      { ...input, executionId: "  execution/1  " },
      { fetch: saveFetch, now: () => savedAt },
    );

    expect(result).toEqual({
      status: "saved",
      key: buildMediaReviewKey({ ...input, executionId: "execution/1" }, savedAt),
    });
    const body = await (uploaded?.get("file") as Blob).text();
    expect(parseMediaReviewJsonl(body).execution_id).toBe("execution/1");

    const historyFetch = mock(async (path: string) => path.includes("/gw/files/list?")
      ? new Response(JSON.stringify({
        bucket: "project-output",
        prefix: "reviews/",
        objects: [{ key: result.key }],
        next_token: null,
      }), { status: 200 })
      : new Response(body, {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      }));
    const entries = await listMediaReviewHistory("project-output", {
      executionId: "execution/1",
      fetch: historyFetch,
    });

    expect(entries).toHaveLength(1);
    expect(entries[0]?.record?.execution_id).toBe("execution/1");
  });

  it("records the complete played-media identity for original and derivative candidates", async () => {
    const cases = [
      {
        played: {
          bucket: "project-output",
          key: "runs/run-1/original.mp4",
          etag: '"original-etag"',
          size: 4096,
          sha256: "original-sha256",
          verification: { manifest_sha256: null, server_attested: true },
        },
        contentHashChecked: "server_attested" as const,
        verificationStatus: "reviewed_server_attested",
      },
      {
        played: {
          bucket: "project-derivatives",
          key: "runs/run-1/derivative.mp4",
          etag: '"derivative-etag"',
          size: 2048,
          sha256: "derivative-sha256",
          verification: { manifest_sha256: "manifest-sha256", server_attested: false },
        },
        contentHashChecked: false as const,
        verificationStatus: "reviewed_unverified_media",
      },
    ];

    for (const testCase of cases) {
      let requestInit: RequestInit | undefined;
      const fetchMock = mock(async (_path: string, init?: RequestInit) => {
        requestInit = init;
        return new Response("{}", { status: 201 });
      });

      await saveMediaReview({
        ...input,
        etag: '"requested-source-etag"',
        serverAttested: true,
        candidate: testCase.played,
      }, { fetch: fetchMock, now: () => savedAt });

      const form = requestInit?.body as FormData;
      const record = JSON.parse((await (form.get("file") as Blob).text()).trim());
      expect(record).toMatchObject({
        source: input.source,
        bucket: testCase.played.bucket,
        key: testCase.played.key,
        etag: testCase.played.etag,
        size: testCase.played.size,
        sha256: testCase.played.sha256,
        manifest_sha256: testCase.played.verification.manifest_sha256,
        media_source: "umrs_stream",
        content_hash_checked: testCase.contentHashChecked,
        server_attested: testCase.played.verification.server_attested,
        verification_status: testCase.verificationStatus,
      });
    }
  });

  it("posts one JSONL review to the source output bucket with provenance", async () => {
    let requestPath = "";
    let requestInit: RequestInit | undefined;
    const fetchMock = mock(async (path: string, init?: RequestInit) => {
      requestPath = path;
      requestInit = init;
      return new Response("{}", { status: 201 });
    });

    const result = await saveMediaReview(input, { fetch: fetchMock, now: () => savedAt });

    const expectedKey = "reviews/execution%2F1/alice%40example/2026-01-02T03:04:05.678Z.jsonl";
    expect(result).toEqual({ status: "saved", key: expectedKey });
    expect(requestPath).toBe("/gw/files/upload");
    expect(requestInit?.method).toBe("POST");
    expect(requestInit?.headers).toBeUndefined();
    expect(requestInit?.body).toBeInstanceOf(FormData);

    const form = requestInit?.body as FormData;
    expect(form.get("bucket")).toBe("project-output");
    expect(form.get("key")).toBe(expectedKey);
    expect(form.get("purpose")).toBe("reviews");
    expect(form.get("create_only")).toBe("true");
    const file = form.get("file");
    expect(file).toBeInstanceOf(Blob);
    expect((file as File).type).toBe("application/x-ndjson");
    const record = JSON.parse((await (file as Blob).text()).trim());
    expect(record).toMatchObject({
      schema_version: 1,
      note: input.note,
      execution_id: "execution/1",
      source: input.source,
      etag: '"source-etag"',
      server_attested: true,
      reviewer: "alice@example",
      reviewed_at: savedAt.toISOString(),
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uses a deterministic key for the same review timestamp", () => {
    expect(buildMediaReviewKey(input, savedAt)).toBe(buildMediaReviewKey(input, savedAt));
    expect(buildMediaReviewKey({ ...input, executionId: null }, savedAt))
      .toContain("reviews/no-execution/");
  });

  it("reports a 409 conflict without retrying or choosing another key", async () => {
    const fetchMock = mock(async () => new Response("{}", { status: 409 }));

    const result = await saveMediaReview(input, { fetch: fetchMock, now: () => savedAt });

    expect(result.status).toBe("conflict");
    expect(result.key).toBe(buildMediaReviewKey(input, savedAt));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("leaves the browser draft intact on transport and HTTP failures", async () => {
    const storage = memoryStorage();
    saveMediaReviewDraft(input.source, "Keep this local draft", input.executionId, storage);
    const transportFailure = mock(async () => { throw new Error("network offline"); });

    const failed = await saveMediaReview(input, { fetch: transportFailure, now: () => savedAt });

    expect(failed.status).toBe("error");
    expect(failed.status === "error" && failed.message).toContain("network offline");
    expect(loadMediaReviewDraft(input.source, input.executionId, storage)).toEqual({
      status: "ready",
      note: "Keep this local draft",
      executionId: input.executionId,
    });

    const httpFailure = mock(async () => new Response("no", { status: 500 }));
    const httpResult = await saveMediaReview(input, { fetch: httpFailure, now: () => savedAt });
    expect(httpResult).toEqual({
      status: "error",
      key: buildMediaReviewKey(input, savedAt),
      message: "Review save failed with HTTP 500.",
    });
    expect(httpFailure).toHaveBeenCalledTimes(1);
    expect(loadMediaReviewDraft(input.source, input.executionId, storage).note)
      .toBe("Keep this local draft");
  });
});
