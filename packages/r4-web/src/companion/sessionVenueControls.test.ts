// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { sessionVenueControl } from "./sessionVenueControls";

const gatewayFetchMock = mock(async (_path: string, _init?: RequestInit) => jsonResponse({}));
mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock }));

const {
  pauseCompanionSessionVenue,
  resumeCompanionSessionVenue,
} = await import("./sessions");

function jsonResponse(body: unknown, status = 200, statusText = ""): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  gatewayFetchMock.mockClear();
  gatewayFetchMock.mockImplementation(async () => jsonResponse({}));
});

describe("session venue control adapter", () => {
  test("POSTs both verbs and encodes the complete session id", async () => {
    gatewayFetchMock
      .mockImplementationOnce(async () => jsonResponse({ state: "paused" }))
      .mockImplementationOnce(async () => jsonResponse({ state: "ongoing" }));

    await pauseCompanionSessionVenue("session /?#%");
    await resumeCompanionSessionVenue("session /?#%");

    expect(gatewayFetchMock.mock.calls).toEqual([
      ["/gw/companion/sessions/session%20%2F%3F%23%25/venue/pause", { method: "POST" }],
      ["/gw/companion/sessions/session%20%2F%3F%23%25/venue/resume", { method: "POST" }],
    ]);
  });

  test("preserves the complete pause and resume response payloads", async () => {
    const paused = {
      session_id: "s1",
      state: "paused",
      runtime: { lease_id: "lease-1", future_field: [1, { retained: true }] },
      future_top_level: { retained: true },
    };
    const resumed = { session_id: "s1", state: "ongoing", another_future_field: 42 };
    gatewayFetchMock
      .mockImplementationOnce(async () => jsonResponse(paused))
      .mockImplementationOnce(async () => jsonResponse(resumed));

    await expect(pauseCompanionSessionVenue("s1")).resolves.toEqual(paused);
    await expect(resumeCompanionSessionVenue("s1")).resolves.toEqual(resumed);
  });

  test("surfaces operation, HTTP status, and server detail for both verbs", async () => {
    gatewayFetchMock
      .mockImplementationOnce(async () => jsonResponse({ detail: "worker is stopped" }, 409, "Conflict"))
      .mockImplementationOnce(async () => jsonResponse({ detail: "runtime unavailable" }, 503, "Unavailable"));

    await expect(pauseCompanionSessionVenue("s1")).rejects.toMatchObject({
      message: "Companion session venue pause request failed: 409 Conflict",
      status: 409,
      cause: { message: "worker is stopped", status: 409 },
    });
    await expect(resumeCompanionSessionVenue("s1")).rejects.toMatchObject({
      message: "Companion session venue resume request failed: 503 Unavailable",
      status: 503,
      cause: { message: "runtime unavailable", status: 503 },
    });
  });

  test("identifies the venue operation for malformed responses", async () => {
    gatewayFetchMock
      .mockImplementationOnce(async () => new Response("{", { status: 200 }))
      .mockImplementationOnce(async () => jsonResponse(null));

    await expect(pauseCompanionSessionVenue("s1")).rejects.toThrow(
      "Malformed companion session venue pause response: invalid JSON",
    );
    await expect(resumeCompanionSessionVenue("s1")).rejects.toThrow(
      "Malformed companion session venue resume response: expected a response object",
    );
  });
});

describe("session venue control eligibility", () => {
  test("offers pause only for an ongoing frontend session", () => {
    expect(sessionVenueControl({ venue: "frontend", state: "ongoing" })).toBe("pause");
    expect(sessionVenueControl({ venue: "local", state: "ongoing" })).toBeNull();
    expect(sessionVenueControl({ state: "ongoing" })).toBeNull();
  });

  test("running worker snapshot", () => {
    expect(sessionVenueControl({ venue: "frontend", state: "running" })).toBe("pause");
    expect(sessionVenueControl({ venue: "frontend", state: "paused" })).toBe("resume");
  });

  test("offers resume only for a paused frontend session", () => {
    expect(sessionVenueControl({ venue: "frontend", state: "paused" })).toBe("resume");
    expect(sessionVenueControl({ venue: "local", state: "paused" })).toBeNull();
    expect(sessionVenueControl({ state: "paused" })).toBeNull();
  });

  test("offers nothing for state-less, terminal, or otherwise ineligible sessions", () => {
    expect(sessionVenueControl({ venue: "frontend" })).toBeNull();
    expect(sessionVenueControl({ venue: "frontend", state: "stopped" })).toBeNull();
    expect(sessionVenueControl({ venue: "frontend", state: "completed" })).toBeNull();
    expect(sessionVenueControl({ venue: "frontend", state: "error" })).toBeNull();
    expect(sessionVenueControl({ venue: "frontend", state: "archived" })).toBeNull();
    expect(sessionVenueControl({ venue: "frontend", state: "active" })).toBeNull();
    expect(sessionVenueControl({ venue: "chat", state: "ongoing" })).toBeNull();
    expect(sessionVenueControl({ venue: "FRONTEND", state: "ongoing" })).toBeNull();
  });
});
