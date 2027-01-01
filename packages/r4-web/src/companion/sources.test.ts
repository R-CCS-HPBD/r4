// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";

import { createSource, importFromSource } from "./sources";

const gatewayFetchMock = mock(async (_path: string, _init?: RequestInit) => jsonResponse({}));
mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock }));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  gatewayFetchMock.mockClear();
  gatewayFetchMock.mockImplementation(async () => jsonResponse({ source: {
    id: "source-1", name: "lab", kind: "webdav", scope: "user", lane: "client",
    base_url: "https://files.example/dav", root_path: "/", has_credential: false,
  } }));
});

describe("source creation", () => {
  test("omits credentials for client lane", async () => {
    await createSource({
      name: "lab",
      kind: "webdav",
      base_url: "https://files.example/dav",
      lane: "client",
      credential: { username: "reader", password: "not-for-the-server" },
    });

    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = gatewayFetchMock.mock.calls[0];
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(path).toBe("/gw/sources");
    expect(init?.method).toBe("POST");
    expect(body.lane).toBe("client");
    expect(body).not.toHaveProperty("credential");
  });

  test("keeps the server-lane credential submission", async () => {
    await createSource({
      name: "lab",
      kind: "webdav",
      base_url: "https://files.example/dav",
      lane: "server",
      credential: { token: "server-token" },
    });

    const [, init] = gatewayFetchMock.mock.calls[0];
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body.lane).toBe("server");
    expect(body.credential).toEqual({ token: "server-token" });
  });
});

describe("source imports", () => {
  test("forwards a durable input batch id", async () => {
    gatewayFetchMock.mockImplementation(async () => jsonResponse({ job_id: "job-1", files: 1 }, 202));

    await importFromSource("source-1", {
      paths: ["a.mp4"],
      bucket: "my-bucket",
      prefix: "incoming",
      batch_id: "batch-123",
    });

    const [path, init] = gatewayFetchMock.mock.calls[0];
    expect(path).toBe("/gw/sources/source-1/import");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      paths: ["a.mp4"],
      bucket: "my-bucket",
      prefix: "incoming",
      batch_id: "batch-123",
    });
  });

  test("keeps imports without a durable input batch id unchanged", async () => {
    gatewayFetchMock.mockImplementation(async () => jsonResponse({ job_id: "job-1", files: 1 }, 202));

    await importFromSource("source-1", {
      paths: ["a.mp4"],
      bucket: "my-bucket",
      prefix: "",
    });

    const [, init] = gatewayFetchMock.mock.calls[0];
    expect(JSON.parse(String(init?.body))).toEqual({
      paths: ["a.mp4"],
      bucket: "my-bucket",
      prefix: "",
    });
  });
});
