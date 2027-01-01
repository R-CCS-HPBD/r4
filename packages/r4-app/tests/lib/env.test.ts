import { describe, expect, test, vi } from "vitest";

import { scopedAppEnv, type AppEnv } from "../../src/env";
import type { ApiFetch } from "../../src/types";

function appEnv(fetch: ApiFetch): AppEnv {
  return {
    fetch,
    commandFetch: (url, init) => fetch(url, { ...init, method: init.method as "GET" | "POST" }),
    eventSource: () => { throw new Error("not used"); },
    base: "/app/next/",
    pathname: () => "/app/next/",
    push: vi.fn(),
    onPopState: () => () => undefined,
    now: () => 0,
    setTitle: vi.fn(),
    assign: vi.fn(),
    open: vi.fn(() => false),
  };
}

function response() {
  return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve("{}") });
}

describe("scopedAppEnv", () => {
  test("every API and command fetch carries the current project and scope signal", async () => {
    const root = vi.fn<ApiFetch>(() => response());
    const scope = new AbortController();
    const env = scopedAppEnv(appEnv(root), "p-new", scope.signal);
    const init = {
      method: "GET" as const,
      headers: { "X-Project-ID": "p-old", accept: "application/json" },
      credentials: "same-origin" as const,
    };
    await env.fetch("/gw/one", init);
    await env.commandFetch("/gw/two", { ...init, method: "POST", body: "{}" });
    expect(root).toHaveBeenCalledTimes(2);
    for (const call of root.mock.calls) {
      expect(call[1].headers).toEqual({ "X-Project-ID": "p-new", accept: "application/json" });
      expect(call[1].signal).toBe(scope.signal);
    }
  });

  test("removes differently-cased or empty stale project headers", async () => {
    const root = vi.fn<ApiFetch>(() => response());
    const scope = new AbortController();
    const env = scopedAppEnv(appEnv(root), "", scope.signal);
    await env.fetch("/gw/one", {
      method: "GET",
      headers: { "x-project-id": "old", "X-PROJECT-ID": "older" },
      credentials: "same-origin",
    });
    expect(root.mock.calls[0]?.[1].headers).toEqual({});
  });

  test("caller and identity cancellation both abort a combined command", async () => {
    const root = vi.fn<ApiFetch>(() => response());
    const scope = new AbortController();
    const caller = new AbortController();
    const env = scopedAppEnv(appEnv(root), "p", scope.signal);
    const pending = env.commandFetch("/gw/two", {
      method: "POST",
      headers: {},
      body: "{}",
      credentials: "same-origin",
      signal: caller.signal,
    });
    const signal = root.mock.calls[0]?.[1].signal;
    expect(signal).not.toBe(scope.signal);
    expect(signal).not.toBe(caller.signal);
    caller.abort();
    expect(signal?.aborted).toBe(true);
    await expect(pending).resolves.toMatchObject({ ok: true });
  });
});
