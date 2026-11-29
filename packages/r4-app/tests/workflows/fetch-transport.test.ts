import { describe, expect, it } from "vitest";

import { createFetchWorkflowTransport } from "../../src/workflows/fetch-transport";

/** Fetch shape only: no network and no response execution semantics. */
describe("same-origin owner transport", () => {
  it("serializes the real owner request without tokens or client persistence", async () => {
    const calls: { input: string; init?: RequestInit }[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      calls.push({ input: String(input), init });
      return {
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        text: async () => JSON.stringify({ status: "ok" }),
      } as Response;
    };
    const transport = createFetchWorkflowTransport(fetcher);

    await expect(
      transport.request({
        method: "POST",
        path: "/gw/workflows/example/plan",
        query: { version: "1.0.0" },
        headers: { accept: "application/json", "X-Project-ID": "default", "content-type": "application/json" },
        body: { parameters: { bucket: "scientist.default.fixture" }, version: "1.0.0" },
      }),
    ).resolves.toMatchObject({ status: 200, body: '{"status":"ok"}' });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toBe("/gw/workflows/example/plan?version=1.0.0");
    expect(calls[0]?.init).toMatchObject({ method: "POST", credentials: "same-origin", cache: "no-store" });
    expect(calls[0]?.init?.headers).toMatchObject({ "X-Project-ID": "default", "content-type": "application/json" });
    expect(calls[0]?.init?.headers).not.toHaveProperty("Authorization");
    expect(calls[0]?.init?.body).toBe('{"parameters":{"bucket":"scientist.default.fixture"},"version":"1.0.0"}');
  });

  it("forwards the cooperative AbortSignal to same-origin fetch", async () => {
    let initSeen: RequestInit | undefined;
    const fetcher: typeof fetch = async (_input, init) => {
      initSeen = init;
      return {
        status: 200,
        headers: new Headers(),
        text: async () => '{"status":"ok"}',
      } as Response;
    };
    const controller = new AbortController();
    const transport = createFetchWorkflowTransport(fetcher);

    await transport.request({
      method: "GET",
      path: "/gw/workflows/executions/wf-fixture",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });

    expect(initSeen?.signal).toBe(controller.signal);
    expect(initSeen?.credentials).toBe("same-origin");
  });
});
