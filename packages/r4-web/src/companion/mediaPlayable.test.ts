// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, it, mock } from "bun:test";

const gatewayFetchMock = mock(async (_path: string, _init?: RequestInit) => jsonResponse({}));

// The view imported below reaches the title bar, which imports accountFetch.
mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock, accountFetch: gatewayFetchMock }));

const {
  buildMediaReviewUrl,
  fetchMediaPlayable,
  selectMediaPlayback,
  verifyMediaPlayback,
} = await import("./mediaPlayable");
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { ReviewContent } = await import("../views/MediaReview");

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("fetchMediaPlayable", () => {
  beforeEach(() => gatewayFetchMock.mockReset());

  it("sends raw bucket and key as encoded query parameters and preserves derivative metadata", async () => {
    const payload = {
      status: "playable" as const,
      derivative: {
        bucket: "project-output",
        key: "runs/run-1/source.h264.mp4",
        content_type: "video/mp4",
        sha256: "abc123",
        bytes: 4096,
        codecs: ["avc1.640028", "mp4a.40.2"],
      },
      verification: { manifest_sha256: "def456", server_attested: true },
    };
    gatewayFetchMock.mockResolvedValue(jsonResponse(payload));

    const result = await fetchMediaPlayable("project output&west", "runs/run 1/a+b&c?.mp4");

    expect(gatewayFetchMock).toHaveBeenCalledWith(
      "/gw/media/playable?bucket=project+output%26west&key=runs%2Frun+1%2Fa%2Bb%26c%3F.mp4",
    );
    expect(result).toEqual({
      ...payload,
      playable: true,
      derivative: { ...payload.derivative, verification: payload.verification },
    });
    if (result.playable) {
      expect(result.derivative.verification).toEqual(payload.verification);
      expect(selectMediaPlayback(result, () => "").candidate.verification).toEqual(payload.verification);
    }
  });

  it("prefers the original before derivative fallback", async () => {
    const payload = {
      status: "playable" as const,
      original: {
        bucket: "project-output",
        key: "runs/run-1/source.hevc.mp4",
        content_type: 'video/mp4; codecs="hvc1"',
        sha256: "original-sha256",
        etag: "original-etag",
        bytes: 8192,
        verification: { manifest_sha256: "original-manifest", server_attested: true },
      },
      derivative: {
        bucket: "project-output",
        key: "runs/run-1/source.h264.mp4",
        content_type: "video/mp4",
        sha256: "derivative-sha256",
      },
    };
    gatewayFetchMock.mockResolvedValue(jsonResponse(payload));

    const result = await fetchMediaPlayable("project-output", "runs/run-1/source.hevc.mp4");

    expect(result).toEqual({ ...payload, playable: true });
    if (!result.playable) throw new Error("Expected a playable response.");
    expect(result.original).toEqual(payload.original);
    const original = selectMediaPlayback(result, () => "probably");
    expect(original.kind).toBe("original");
    expect(original.candidate).toEqual(payload.original);
    expect(original.candidate.verification).toEqual(payload.original.verification);
    expect(original.url).toBe(buildMediaReviewUrl(payload.original));

    for (const support of ["", "no"]) {
      const fallback = selectMediaPlayback(result, () => support);
      expect(fallback.kind).toBe("derivative");
      expect(fallback.candidate).toEqual(payload.derivative);
      expect(fallback.url).toBe(buildMediaReviewUrl(payload.derivative));
    }

    gatewayFetchMock.mockResolvedValue(jsonResponse({ status: "playable" }));
    await expect(fetchMediaPlayable("project-output", "runs/run-1/source.hevc.mp4")).rejects.toThrow(
      "malformed response: response has no derivative key.",
    );
  });

  it.each([false, null, undefined, "true"])(
    "uses the derivative when original server_attested is %s",
    async (serverAttested: unknown) => {
      const payload = {
        playable: true as const,
        original: {
          bucket: "project-output",
          key: "runs/run-1/source.hevc.mp4",
          content_type: "video/mp4",
          etag: "original-etag",
          verification: { server_attested: serverAttested },
        },
        derivative: {
          bucket: "project-output",
          key: "runs/run-1/source.h264.mp4",
          content_type: "video/mp4",
          etag: "derivative-etag",
        },
      };
      gatewayFetchMock.mockResolvedValue(jsonResponse(payload));

      const result = await fetchMediaPlayable("project-output", "runs/run-1/source.hevc.mp4");
      const selection = selectMediaPlayback(result, () => "probably");

      expect(selection?.kind).toBe("derivative");
      expect(selection?.candidate).toEqual(payload.derivative);
      expect(selection?.url).toBe(buildMediaReviewUrl(payload.derivative));
    },
  );

  it("aborts original playback when its ETag changes", async () => {
    const payload = {
      status: "playable" as const,
      original: {
        bucket: "project-output",
        key: "runs/run-1/source.hevc.mp4",
        content_type: "video/mp4",
        etag: "original-etag",
        verification: { server_attested: true },
      },
      derivative: {
        bucket: "project-output",
        key: "runs/run-1/source.h264.mp4",
        content_type: "video/mp4",
      },
    };
    const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: () => null },
    });

    try {
      for (const currentEtag of ['"changed-etag"', null]) {
        gatewayFetchMock.mockReset();
        gatewayFetchMock.mockResolvedValueOnce(jsonResponse(payload));
        gatewayFetchMock.mockResolvedValueOnce(new Response(null, {
          status: 200,
          headers: currentEtag === null ? undefined : { ETag: currentEtag },
        }));
        const result = await fetchMediaPlayable("project-output", payload.original.key);
        if (!result.playable) throw new Error("Expected a playable response.");
        const selection = selectMediaPlayback(result, () => "probably");
        let attachedUrl: string | null = null;
        let message = "";

        try {
          attachedUrl = (await verifyMediaPlayback(selection)).url;
        } catch (error) {
          message = error instanceof Error ? error.message : String(error);
        }

        expect(attachedUrl).toBeNull();
        expect(message).toContain("original media ETag changed or is missing");
        expect(gatewayFetchMock).toHaveBeenNthCalledWith(
          2,
          buildMediaReviewUrl(payload.original),
          { method: "HEAD" },
        );
        const markup = renderToStaticMarkup(createElement(ReviewContent, {
          state: { kind: "error", message },
          requestedSource: { bucket: "project-output", key: payload.original.key },
        }));
        expect(markup).toContain("Media review unavailable:");
        expect(markup).toContain(message);
        expect(markup).not.toContain("<video");
        expect(markup).not.toContain("<audio");
        expect(markup).not.toContain("<img");
      }
    } finally {
      if (originalStorage) {
        Object.defineProperty(globalThis, "localStorage", originalStorage);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  });

  it("allows a matching original ETag and leaves derivative-only playback unchanged", async () => {
    const original = {
      kind: "original" as const,
      candidate: {
        bucket: "project-output",
        key: "runs/run-1/source.hevc.mp4",
        content_type: "video/mp4",
        etag: "original-etag",
      },
      url: buildMediaReviewUrl({ bucket: "project-output", key: "runs/run-1/source.hevc.mp4" })!,
    };
    gatewayFetchMock.mockResolvedValue(new Response(null, {
      status: 200,
      headers: { ETag: '"original-etag"' },
    }));

    await expect(verifyMediaPlayback(original)).resolves.toBe(original);
    expect(gatewayFetchMock).toHaveBeenCalledWith(original.url, { method: "HEAD" });

    const derivative = {
      kind: "derivative" as const,
      candidate: {
        bucket: "project-output",
        key: "runs/run-1/source.h264.mp4",
        content_type: "video/mp4",
      },
      url: buildMediaReviewUrl({ bucket: "project-output", key: "runs/run-1/source.h264.mp4" })!,
    };
    gatewayFetchMock.mockReset();
    await expect(verifyMediaPlayback(derivative)).resolves.toBe(derivative);
    expect(gatewayFetchMock).not.toHaveBeenCalled();
  });

  it("forwards an abort signal to the gateway", async () => {
    const controller = new AbortController();
    gatewayFetchMock.mockResolvedValue(jsonResponse({ playable: false }));

    await fetchMediaPlayable("project-output", "runs/run-1/source.mov", { signal: controller.signal });

    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
    expect(gatewayFetchMock.mock.calls[0]?.[0]).toBe(
      "/gw/media/playable?bucket=project-output&key=runs%2Frun-1%2Fsource.mov",
    );
    expect(gatewayFetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  });

  it("accepts the flat boolean playable form without inventing identity", async () => {
    const payload = {
      playable: true as const,
      bucket: "project-output",
      key: "runs/run-2/derivative.mp4",
      content_type: "video/mp4",
      sha256: "fedcba",
      duration_ms: 1250,
    };
    gatewayFetchMock.mockResolvedValue(jsonResponse(payload));

    const result = await fetchMediaPlayable("project-output", "runs/run-2/source.mov");

    expect(result).toEqual({ ...payload, derivative: payload });
  });

  it("returns a typed not-playable result with its reason and metadata", async () => {
    const payload = {
      status: "not_playable" as const,
      reason: "no_verified_derivative",
      source: { bucket: "project-output", key: "source.hevc.mp4" },
    };
    gatewayFetchMock.mockResolvedValue(jsonResponse(payload));

    const result = await fetchMediaPlayable("project-output", "source.hevc.mp4");

    expect(result).toEqual({ ...payload, playable: false });
    if (!result.playable) expect(result.reason).toBe("no_verified_derivative");
  });

  it("preserves reason_code in the boolean not-playable form", async () => {
    const payload = { playable: false as const, reason_code: "derivative_not_verified", attempts: 2 };
    gatewayFetchMock.mockResolvedValue(jsonResponse(payload));

    const result = await fetchMediaPlayable("project-output", "source.hevc.mp4");

    expect(result).toEqual(payload);
    if (!result.playable) expect(result.reason_code).toBe("derivative_not_verified");
  });

  it("turns non-OK responses into errors with HTTP status and response detail", async () => {
    gatewayFetchMock.mockResolvedValue(
      new Response('{"detail":"derivative index unavailable"}', {
        status: 503,
        statusText: "Service Unavailable",
      }),
    );

    await expect(fetchMediaPlayable("project-output", "source.hevc.mp4")).rejects.toThrow(
      'Media playable lookup failed: HTTP 503 Service Unavailable: {"detail":"derivative index unavailable"}',
    );
  });

  it("rejects malformed JSON", async () => {
    gatewayFetchMock.mockResolvedValue(new Response("{not-json", { status: 200 }));

    await expect(fetchMediaPlayable("project-output", "source.hevc.mp4")).rejects.toThrow(
      "Media playable lookup failed: response is not valid JSON.",
    );
  });

  it.each([
    ["null", null],
    ["array", ["playable"]],
    ["string", "playable"],
    ["number", 1],
  ])("rejects a non-object %s response", async (_label: string, payload: unknown) => {
    gatewayFetchMock.mockResolvedValue(jsonResponse(payload));

    await expect(fetchMediaPlayable("project-output", "source.hevc.mp4")).rejects.toThrow(
      "malformed response: response is not a JSON object.",
    );
  });

  it.each([
    ["missing playable status", { derivative: { key: "derivative.mp4" } }, "no playable status"],
    ["unknown status", { status: "unknown" }, "status must be 'playable' or 'not_playable'"],
    ["non-boolean flag", { playable: "true" }, "playable flag must be a boolean"],
    [
      "conflicting status",
      { status: "playable", playable: false, key: "derivative.mp4" },
      "conflicting playable status",
    ],
  ])("rejects %s", async (_label: string, payload: unknown, detail: string) => {
    gatewayFetchMock.mockResolvedValue(jsonResponse(payload));

    await expect(fetchMediaPlayable("project-output", "source.hevc.mp4")).rejects.toThrow(detail);
  });

  it.each([
    ["missing derivative", { status: "playable" }],
    ["null derivative", { status: "playable", derivative: null }],
    ["empty derivative key", { status: "playable", derivative: { key: "" } }],
    ["non-string flat key", { playable: true, key: 42 }],
  ])("rejects a playable response with %s", async (_label: string, payload: unknown) => {
    gatewayFetchMock.mockResolvedValue(jsonResponse(payload));

    await expect(fetchMediaPlayable("project-output", "source.hevc.mp4")).rejects.toThrow(
      "malformed response: response has no derivative key.",
    );
  });
});

describe("buildMediaReviewUrl", () => {
  it("matches the CLI inline URL encoding and preserves key slashes", () => {
    expect(buildMediaReviewUrl({
      bucket: "project output+review&draft",
      key: "runs/run 1/review #1?draft=true&x=100%.mp4",
    })).toBe(
      "/gw/files/download/runs/run%201/review%20%231%3Fdraft%3Dtrue%26x%3D100%25.mp4"
      + "?bucket=project+output%2Breview%26draft&disposition=inline",
    );
    expect(buildMediaReviewUrl({ bucket: "project/output", key: "runs/clip.mp4" })).toBe(
      "/gw/files/download/runs/clip.mp4?bucket=project%2Foutput&disposition=inline",
    );
  });

  it("does not build a URL without a complete derivative location", () => {
    expect(buildMediaReviewUrl({ key: "runs/clip.mp4" })).toBeNull();
    expect(buildMediaReviewUrl({ bucket: "project-output" })).toBeNull();
    expect(buildMediaReviewUrl({ bucket: "", key: "runs/clip.mp4" })).toBeNull();
    expect(buildMediaReviewUrl({ bucket: "project-output", key: "" })).toBeNull();
    expect(buildMediaReviewUrl({ bucket: null, key: "runs/clip.mp4" })).toBeNull();
    expect(buildMediaReviewUrl({ bucket: "project-output", key: null })).toBeNull();
  });
});
