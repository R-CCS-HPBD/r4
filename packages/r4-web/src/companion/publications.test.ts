// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import {
  fetchPublications,
  isPublicationRecord,
  listPublications,
  publicationDraftDownloadUrl,
  publicationDetails,
  type PublicationArtifact,
} from "./publications";
import { describeFailure } from "./format";

const gatewayFetchMock = mock(async (_path: string, _init?: RequestInit) => jsonResponse([]));
mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock }));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function artifact(
  publicationId: string,
  metadata: Record<string, unknown>,
  artifactType = "result",
): PublicationArtifact {
  return {
    id: `artifact-${publicationId}`,
    artifact_type: artifactType,
    name: `publication record ${publicationId}`,
    uri: `s3://research/publications/${publicationId}.json`,
    metadata: { publication_id: publicationId, ...metadata },
  };
}

beforeEach(() => {
  gatewayFetchMock.mockClear();
  gatewayFetchMock.mockImplementation(async () => jsonResponse([]));
});

describe("publication artifact reader", () => {
  test("requests the bounded result prefix and keeps only typed publication records", async () => {
    const record = artifact("pub-round-1", {
      kind: "record",
      title: "A measured result",
      content_uri: "s3://research/publications/pub-round-1.md",
      claims: 1,
      evidence: 1,
    });
    const rows = [
      record,
      artifact("pub-draft", { kind: "draft" }),
      artifact("pub-body", { kind: "body" }),
      artifact("pub-unrelated", { kind: "result" }),
      artifact("pub-wrong-type", { kind: "record" }, "dataset"),
      { id: "not-a-record", artifact_type: "result", name: "publication record missing metadata" },
    ];
    gatewayFetchMock.mockImplementation(async () => jsonResponse(rows));

    const result = await fetchPublications({ limit: 25, offset: 50 });

    expect(result).toEqual([record]);
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = gatewayFetchMock.mock.calls[0];
    const url = new URL(path, "https://console.invalid");
    expect(url.pathname).toBe("/gw/artifacts");
    expect(url.searchParams.get("artifact_type")).toBe("result");
    expect(url.searchParams.get("name_prefix")).toBe("publication record");
    expect(url.searchParams.get("limit")).toBe("25");
    expect(url.searchParams.get("offset")).toBe("50");
    expect(url.searchParams.has("project_id")).toBe(false);
    expect(init?.method).toBeUndefined();
    expect(listPublications).not.toBe(fetchPublications);
  });

  test("accepts the registry's object-wrapped rows without reading object bytes", async () => {
    const record = artifact("pub-wrapped", { kind: "record" });
    gatewayFetchMock.mockImplementation(async () => jsonResponse({ rows: [record] }));

    await expect(fetchPublications()).resolves.toEqual([record]);
    expect(gatewayFetchMock.mock.calls[0][0]).toContain("/gw/artifacts?");
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
  });

  test("fetches every bounded publication page in order", async () => {
    const first = artifact("pub-1", { kind: "record" });
    const second = artifact("pub-2", { kind: "record" });
    const third = artifact("pub-3", { kind: "record" });
    gatewayFetchMock
      .mockImplementationOnce(async () => jsonResponse([
        first,
        artifact("pub-draft", { kind: "draft" }),
      ]))
      .mockImplementationOnce(async () => jsonResponse([
        { id: "malformed-row" },
        second,
      ]))
      .mockImplementationOnce(async () => jsonResponse([third]));

    const result = await listPublications({ limit: 2 });

    expect(result).toEqual([first, second, third]);
    expect(gatewayFetchMock).toHaveBeenCalledTimes(3);
    const requests = gatewayFetchMock.mock.calls.map(
      ([path]: [string, RequestInit?]) => new URL(path, "https://example.invalid"),
    );
    expect(requests.map((url: URL) => url.searchParams.get("offset"))).toEqual(["0", "2", "4"]);
    expect(requests.every((url: URL) => url.searchParams.get("limit") === "2")).toBe(true);
  });

  test("rejects malformed and unsuccessful gateway responses", async () => {
    gatewayFetchMock.mockImplementation(async () => jsonResponse({ detail: "denied" }, 403));
    // The server's own words and the status; no route or transport wording.
    await expect(fetchPublications()).rejects.toMatchObject({ message: "denied", status: 403 });
    gatewayFetchMock.mockImplementation(async () => new Response(
      "<html><body><h1>502 Bad Gateway</h1></body></html>", { status: 502, statusText: "Bad Gateway" },
    ));
    const cause = await fetchPublications().catch((error: unknown) => error);
    expect(describeFailure("The publications could not be loaded", cause)).toEqual({
      sentence: "The publications could not be loaded: the server is unreachable (502).",
      detail: "",
    });

    gatewayFetchMock.mockImplementation(async () => new Response("{", { status: 200 }));
    await expect(fetchPublications()).rejects.toThrow("Malformed publications response: invalid JSON");

    gatewayFetchMock.mockImplementation(async () => jsonResponse({ unexpected: [] }));
    await expect(fetchPublications()).rejects.toThrow(
      "Malformed publications response: expected an artifact list",
    );
  });

  test("requires both metadata markers and a non-empty publication id", () => {
    expect(isPublicationRecord(artifact("pub-1", { kind: "record" }))).toBe(true);
    expect(isPublicationRecord(artifact("pub-1", { kind: "draft" }))).toBe(false);
    expect(isPublicationRecord(artifact("", { kind: "record" }))).toBe(false);
    expect(isPublicationRecord({ metadata: { publication_id: "pub-1", kind: "record" } })).toBe(true);
  });
});

describe("publication metadata projection", () => {
  test("uses stored title, URI, claims and evidence without deriving verification", () => {
    const row = artifact("pub-counts", {
      kind: "record",
      title: "Stored title",
      content_uri: "s3://research/publications/pub-counts.md",
      claims: 2,
      evidence: 3,
    });

    expect(publicationDetails(row)).toEqual({
      publicationId: "pub-counts",
      title: "Stored title",
      contentUri: "s3://research/publications/pub-counts.md",
      claimCount: 2,
      evidenceCount: 3,
    });
    expect("verified" in publicationDetails(row)).toBe(false);
  });

  test("keeps absent display fields unavailable instead of fabricating them", () => {
    const row = artifact("pub-minimal", { kind: "record" });
    expect(publicationDetails(row)).toEqual({
      publicationId: "pub-minimal",
      title: null,
      contentUri: null,
      claimCount: null,
      evidenceCount: null,
    });
    expect(publicationDetails(row).contentUri).not.toBe(row.uri);
  });
});

describe("publication draft download", () => {
  test("builds the authenticated gateway route with the media helper's encoding", () => {
    expect(publicationDraftDownloadUrl(
      "s3://research output/round 1/draft #1.md",
    )).toBe(
      "/gw/files/download/round%201/draft%20%231.md?bucket=research+output",
    );
  });

  test("does not build links for legacy, non-S3 or incomplete draft values", () => {
    expect(publicationDraftDownloadUrl(null)).toBeNull();
    expect(publicationDraftDownloadUrl("https://example.invalid/draft.md")).toBeNull();
    expect(publicationDraftDownloadUrl("s3://research-only")).toBeNull();
    expect(publicationDraftDownloadUrl("s3://research/")).toBeNull();
  });

  test("never substitutes the artifact JSON record for a missing draft", () => {
    const row = artifact("pub-legacy-download", { kind: "record" });
    expect(publicationDraftDownloadUrl(publicationDetails(row).contentUri)).toBeNull();
    expect(row.uri).toContain(".json");
  });
});
