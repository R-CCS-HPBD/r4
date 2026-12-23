// @ts-expect-error -- Bun supplies this runtime-only module; r4-web has no Bun types.
import { beforeEach, describe, expect, it, mock } from "bun:test";

type GatewayHandler = (path: string, init?: RequestInit) => Promise<Response>;

let handler: GatewayHandler = async () => {
  throw new Error("gateway handler was not configured");
};
const gatewayFetchMock = mock((path: string, init?: RequestInit) => handler(path, init));
mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock }));

const { lookupUploads } = await import("./mediaTree");

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function inventory(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    path: `file-${index}.txt`,
    size: index,
    sha256: index.toString(16).padStart(64, "0"),
  }));
}

beforeEach(() => {
  gatewayFetchMock.mockClear();
  handler = async () => jsonResponse({ items: [] });
});

describe("lookupUploads cancellation", () => {
  it("forwards the same caller signal to every chunk request", async () => {
    const controller = new AbortController();
    const signals: Array<AbortSignal | null | undefined> = [];
    handler = async (_path, init) => {
      signals.push(init?.signal);
      return jsonResponse({ items: [] });
    };

    await lookupUploads("project-input", inventory(1001), {
      rootLabel: "chosen",
      signal: controller.signal,
    });

    expect(signals).toEqual([controller.signal, controller.signal]);
  });

  it("does not request later chunks after the caller aborts", async () => {
    const controller = new AbortController();
    let requests = 0;
    handler = async () => {
      requests += 1;
      controller.abort();
      return jsonResponse({ items: [] });
    };

    const pending = lookupUploads("project-input", inventory(1001), {
      signal: controller.signal,
    });

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(requests).toBe(1);
  });
});
