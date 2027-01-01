// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, it, mock } from "bun:test";

import { saveMediaReview, type MediaReviewSaveInput } from "./mediaReviewSave";

type GatewayHandler = (path: string, init?: RequestInit) => Promise<Response>;

let handler: GatewayHandler = async () => {
  throw new Error("gateway handler was not configured");
};
const gatewayFetchMock = mock((path: string, init?: RequestInit) => handler(path, init));
mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock }));

const {
  listMediaReviewHistory,
  mediaReviewDownloadUrl,
  parseMediaReviewJsonl,
} = await import("./mediaReviewHistory");

const savedAt = new Date("2026-01-02T03:04:05.678Z");
const reviewInput: MediaReviewSaveInput = {
  source: { bucket: "project-output", key: "runs/run-1/source.mp4" },
  note: "Check the second frame.",
  executionId: "execution/1",
  reviewer: "alice@example",
  candidate: {
    bucket: "project-derivatives",
    key: "runs/run-1/review.mp4",
    etag: '"played-etag"',
    size: 2048,
    sha256: "played-sha256",
    verification: { manifest_sha256: "manifest-sha256", server_attested: true },
  },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function listing(objects: Array<{ key: string }>, nextToken: string | null = null): Response {
  return jsonResponse({ bucket: "project-output", prefix: "reviews/", objects, next_token: nextToken });
}

function listedRecord(note: string, executionId: string | null): Record<string, unknown> {
  return {
    schema_version: 1,
    note,
    execution_id: executionId,
    source: { bucket: "project-output", key: "runs/source.mp4" },
    bucket: "project-output",
    key: "runs/played.mp4",
    etag: null,
    size: null,
    sha256: null,
    manifest_sha256: null,
    media_source: "umrs_stream",
    content_hash_checked: false,
    server_attested: null,
    verification_status: "reviewed_unverified_media",
    reviewer: "web",
    reviewed_at: savedAt.toISOString(),
  };
}

beforeEach(() => {
  gatewayFetchMock.mockClear();
  handler = async () => {
    throw new Error("gateway handler was not configured");
  };
});

describe("media review history", () => {
  it("returns an empty history after one reviews-only listing", async () => {
    const requests: string[] = [];
    handler = async (path) => {
      requests.push(path);
      return listing([]);
    };

    await expect(listMediaReviewHistory("project-output")).resolves.toEqual([]);
    expect(requests).toEqual(["/gw/files/list?bucket=project-output&prefix=reviews%2F"]);
  });

  it("follows continuation tokens and downloads every listed review", async () => {
    const firstKey = "reviews/execution-1/web/first.jsonl";
    const secondKey = "reviews/execution-2/web/second.jsonl";
    const requests: string[] = [];
    const records = new Map([
      [firstKey, listedRecord("first", "execution-1")],
      [secondKey, listedRecord("second", "execution-2")],
    ]);
    handler = async (path) => {
      requests.push(path);
      if (path.includes("/gw/files/list?")) {
        return path.includes("token=")
          ? listing([{ key: secondKey }])
          : listing([{ key: firstKey }], "page 2/?");
      }
      const key = [firstKey, secondKey].find((candidate) =>
        path === mediaReviewDownloadUrl("project-output", candidate),
      );
      if (!key) throw new Error(`unexpected download ${path}`);
      return new Response(`${JSON.stringify(records.get(key))}\n`);
    };

    const entries = await listMediaReviewHistory("project-output");

    expect(entries.map((entry) => entry.key)).toEqual([firstKey, secondKey]);
    expect(entries.map((entry) => entry.record?.note)).toEqual(["first", "second"]);
    expect(requests[1]).toBe(
      "/gw/files/list?bucket=project-output&prefix=reviews%2F&token=page+2%2F%3F",
    );
    expect(requests.filter((path) => path.includes("/download/"))).toHaveLength(2);
  });

  it("lists only the selected execution prefix and retains exact record filtering", async () => {
    const matchingKey = "reviews/execution%2F1/web/matching.jsonl";
    const differentKey = "reviews/execution-2/web/different.jsonl";
    const nullKey = "reviews/execution%2F1/web/null.jsonl";
    const keys = [matchingKey, differentKey, nullKey];
    const records = new Map([
      [matchingKey, listedRecord("matching", "execution/1")],
      [differentKey, listedRecord("different", "execution-2")],
      [nullKey, listedRecord("null", null)],
    ]);
    const requests: string[] = [];
    handler = async (path) => {
      requests.push(path);
      if (path.includes("/gw/files/list?")) {
        const params = new URL(path, "https://gateway.invalid").searchParams;
        expect(params.get("prefix")).toBe("reviews/execution%2F1/");
        return params.get("token")
          ? listing([{ key: nullKey }])
          : listing([{ key: matchingKey }, { key: differentKey }], "page 2/?");
      }
      const key = keys.find((candidate) =>
        path === mediaReviewDownloadUrl("project-output", candidate),
      );
      if (!key) throw new Error(`unexpected download ${path}`);
      return new Response(`${JSON.stringify(records.get(key))}\n`);
    };

    const entries = await listMediaReviewHistory("project-output", { executionId: " execution/1 " });

    expect(entries.map((entry) => entry.key)).toEqual([matchingKey]);
    expect(entries[0]?.record?.execution_id).toBe("execution/1");
    expect(requests.slice(0, 2)).toEqual([
      "/gw/files/list?bucket=project-output&prefix=reviews%2Fexecution%252F1%2F",
      "/gw/files/list?bucket=project-output&prefix=reviews%2Fexecution%252F1%2F&token=page+2%2F%3F",
    ]);
    expect(requests.filter((path) => path.includes("/download/"))).toEqual(
      [matchingKey, nullKey].map((key) => mediaReviewDownloadUrl("project-output", key)),
    );
    expect(requests).not.toContain(mediaReviewDownloadUrl("project-output", differentKey));
  });

  it("keeps blank execution filters unfiltered and trims exact filters", async () => {
    const firstKey = "reviews/execution-1/web/first.jsonl";
    const secondKey = "reviews/execution-2/web/second.jsonl";
    const records = new Map([
      [firstKey, listedRecord("first", "execution-1")],
      [secondKey, listedRecord("second", null)],
    ]);
    const listRequests: string[] = [];
    handler = async (path) => {
      if (path.includes("/gw/files/list?")) {
        listRequests.push(path);
        return listing([{ key: firstKey }, { key: secondKey }]);
      }
      const key = path === mediaReviewDownloadUrl("project-output", firstKey)
        ? firstKey
        : secondKey;
      return new Response(`${JSON.stringify(records.get(key))}\n`);
    };

    for (const executionId of [null, "", " \t "]) {
      const entries = await listMediaReviewHistory("project-output", { executionId });
      expect(entries.map((entry) => entry.key)).toEqual([firstKey, secondKey]);
    }
    const omitted = await listMediaReviewHistory("project-output");
    expect(omitted.map((entry) => entry.key)).toEqual([firstKey, secondKey]);

    const trimmed = await listMediaReviewHistory("project-output", {
      executionId: "  execution-1  ",
    });
    expect(trimmed.map((entry) => entry.key)).toEqual([firstKey]);
    expect(listRequests).toEqual([
      "/gw/files/list?bucket=project-output&prefix=reviews%2F",
      "/gw/files/list?bucket=project-output&prefix=reviews%2F",
      "/gw/files/list?bucket=project-output&prefix=reviews%2F",
      "/gw/files/list?bucket=project-output&prefix=reviews%2F",
      "/gw/files/list?bucket=project-output&prefix=reviews%2Fexecution-1%2F",
    ]);
  });

  it("round trips the exact schema-v1 record written by saveMediaReview", async () => {
    let uploaded: FormData | undefined;
    const saveFetch = mock(async (_path: string, init?: RequestInit) => {
      uploaded = init?.body as FormData;
      return new Response("{}", { status: 201 });
    });
    const saved = await saveMediaReview(reviewInput, { fetch: saveFetch, now: () => savedAt });
    expect(saved.status).toBe("saved");
    const key = saved.status === "saved" ? saved.key : "";
    const body = await (uploaded?.get("file") as Blob).text();

    handler = async (path) => path.includes("/gw/files/list?")
      ? listing([{ key }])
      : new Response(body, { headers: { "content-type": "application/x-ndjson" } });
    const [entry] = await listMediaReviewHistory("project-output");

    expect(entry).toEqual({
      key,
      record: {
        schema_version: 1,
        note: reviewInput.note,
        execution_id: reviewInput.executionId,
        source: reviewInput.source,
        bucket: reviewInput.candidate?.bucket,
        key: reviewInput.candidate?.key,
        etag: reviewInput.candidate?.etag,
        size: reviewInput.candidate?.size,
        sha256: reviewInput.candidate?.sha256,
        manifest_sha256: reviewInput.candidate?.verification?.manifest_sha256,
        media_source: "umrs_stream",
        content_hash_checked: "server_attested",
        server_attested: true,
        verification_status: "reviewed_server_attested",
        reviewer: reviewInput.reviewer,
        reviewed_at: savedAt.toISOString(),
      },
    });
    expect(mediaReviewDownloadUrl("project-output", key)).toBe(
      "/gw/files/download/reviews/execution%252F1/alice%2540example/"
        + "2026-01-02T03%3A04%3A05.678Z.jsonl?bucket=project-output",
    );
  });

  it("returns an explicit row error for malformed JSONL without inventing metadata", async () => {
    const key = "reviews/execution-1/web/broken.jsonl";
    handler = async (path) => path.includes("/gw/files/list?")
      ? listing([{ key }])
      : new Response("this is not JSONL\n");

    const [entry] = await listMediaReviewHistory("project-output");

    expect(entry.key).toBe(key);
    expect(entry.record).toBeUndefined();
    expect(entry.error).toContain("Malformed media review");
    expect(entry.error).toContain("JSON");
  });

  it("rejects listed keys outside reviews/ and does not download them", async () => {
    const requests: string[] = [];
    handler = async (path) => {
      requests.push(path);
      return listing([{ key: "runs/not-a-review.jsonl" }]);
    };

    await expect(listMediaReviewHistory("project-output"))
      .rejects.toThrow("outside reviews/");
    expect(requests).toHaveLength(1);
  });

  it("rejects a syntactically valid record with the wrong schema", () => {
    expect(() => parseMediaReviewJsonl('{"schema_version":2,"note":"no"}\n'))
      .toThrow("schema_version must be 1");
  });
});
