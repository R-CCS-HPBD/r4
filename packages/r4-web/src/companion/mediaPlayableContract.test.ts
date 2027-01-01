// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, it, mock } from "bun:test";
// @ts-expect-error -- Bun provides node:fs; the production tsconfig has no Node types.
import { readFileSync } from "node:fs";

const gatewayFetchMock = mock(async (_path: string, _init?: RequestInit) => jsonResponse({}));

mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock }));

const {
  buildMediaReviewUrl,
  fetchMediaPlayable,
  selectMediaPlayback,
  verifyMediaPlayback,
} = await import("./mediaPlayable");

type FixtureIdentity = {
  bucket: string;
  key: string;
  content_type: string;
  etag: string;
  size: number;
  sha256: string | null;
  verification: {
    server_attested: boolean;
    manifest_sha256: string | null;
  };
};

type FixtureResponse = {
  playable: boolean;
  status: string;
  original: FixtureIdentity;
  derivative?: FixtureIdentity;
  reason?: string;
  reason_code?: string;
};

type FixtureResponseName = "playable" | "original_only" | "original_unattested";

type MediaPlayableFixture = {
  request: { query: { bucket: string; key: string } };
  responses: Record<FixtureResponseName, FixtureResponse>;
};

const fixtureUrl = new URL(
  "../../../../umrs/tests/fixtures/media_playable_contract.json",
  import.meta.url,
);

function readFixture(): MediaPlayableFixture {
  try {
    return JSON.parse(readFileSync(fixtureUrl, "utf8") as string) as MediaPlayableFixture;
  } catch (error) {
    throw new Error(
      `Required UMRS media playable fixture is unavailable: ${fixtureUrl.pathname}`,
      { cause: error },
    );
  }
}

const fixture = readFixture();

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

async function fetchFixture(name: FixtureResponseName) {
  gatewayFetchMock.mockResolvedValue(jsonResponse(fixture.responses[name]));
  return fetchMediaPlayable(fixture.request.query.bucket, fixture.request.query.key);
}

describe("UMRS media playable fixture contract", () => {
  beforeEach(() => gatewayFetchMock.mockReset());

  it.each(["playable", "original_only", "original_unattested"] as const)(
    "preserves every identity in the %s response",
    async (name: FixtureResponseName) => {
      const answer = fixture.responses[name];
      const result = await fetchFixture(name);

      expect(result.playable).toBe(answer.playable);
      expect(result.original).toEqual(answer.original);
      if (name === "playable") {
        expect(result.playable).toBe(true);
        if (result.playable) expect(result.derivative).toEqual(answer.derivative);
      }
    },
  );

  it("selects an attested original from original_only when the browser supports it", async () => {
    const answer = fixture.responses.original_only;
    const result = await fetchFixture("original_only");
    const selection = selectMediaPlayback(result, () => "probably");

    expect(selection).not.toBeNull();
    if (selection === null) throw new Error("Expected an original selection.");
    expect(selection.kind).toBe("original");
    expect(selection.candidate).toEqual(answer.original);
    expect(selection.url).toBe(buildMediaReviewUrl(answer.original));
  });

  it.each([
    ["original_only", ""],
    ["original_unattested", ""],
    ["original_unattested", "maybe"],
    ["original_unattested", "probably"],
  ] as const)("does not select %s with browser support %s", async (
    name: FixtureResponseName,
    support: string,
  ) => {
    const result = await fetchFixture(name);

    expect(selectMediaPlayback(result, () => support)).toBeNull();
  });

  it("revalidates an original selected from a not-playable response", async () => {
    const result = await fetchFixture("original_only");
    const selection = selectMediaPlayback(result, () => "probably");
    if (selection === null) throw new Error("Expected an original selection.");
    gatewayFetchMock.mockResolvedValue(new Response(null, {
      status: 200,
      headers: { ETag: '"a-different-etag"' },
    }));

    await expect(verifyMediaPlayback(selection)).rejects.toThrow(
      "The original media ETag changed or is missing; review aborted.",
    );
    expect(gatewayFetchMock).toHaveBeenNthCalledWith(2, selection.url, { method: "HEAD" });
  });

  it.each([null, {}, [], { key: "" }, "not-an-object", 42].map((original) => [original]))(
    "rejects a not-playable response whose original is %s",
    async (original: unknown) => {
      gatewayFetchMock.mockResolvedValue(jsonResponse({
        playable: false,
        status: "not_playable",
        reason: "No verified playable copy is available.",
        original,
      }));

      await expect(fetchMediaPlayable("alice-data", "videos/source.mov")).rejects.toThrow(
        "malformed response: response has no original key.",
      );
    },
  );
});
