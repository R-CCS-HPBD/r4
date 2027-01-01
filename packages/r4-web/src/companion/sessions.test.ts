// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import {
  archiveCompanionSession,
  getCompanionSession,
  listCompanionSessions,
} from "./sessions";
import { describeFailure } from "./format";

const gatewayFetchMock = mock(async (_path: string, _init?: RequestInit) => jsonResponse({}));
mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock }));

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

describe("companion session lifecycle", () => {
  test("lists the hosted snapshots envelope and preserves unknown fields", async () => {
    const payload = {
      snapshots: [{
        session_id: "s1",
        name: "Investigation",
        updated_at: "2026-10-18T12:00:00Z",
        venue: "hosted",
        state: "ongoing",
        archived_at: "",
        revision: 4,
        server_only: { owner: "umrs" },
      }],
      count: 1,
      server_envelope_field: "preserved",
    };
    gatewayFetchMock.mockImplementationOnce(async () => jsonResponse(payload));

    const result = await listCompanionSessions();

    expect(result).toEqual(payload);
    expect(result.snapshots[0].server_only).toEqual({ owner: "umrs" });
    expect(result.server_envelope_field).toBe("preserved");
    expect(gatewayFetchMock).toHaveBeenCalledWith("/gw/companion/sessions", { method: "GET" });
  });

  test("reads one session detail without rebuilding its server record", async () => {
    const payload = {
      session_id: "session-1",
      state: "stopped",
      archived_at: "2026-10-18T12:30:00Z",
      future_field: [1, { nested: true }],
    };
    gatewayFetchMock.mockImplementationOnce(async () => jsonResponse(payload));

    const result = await getCompanionSession("session-1");

    expect(result).toEqual(payload);
    expect(result.future_field).toEqual([1, { nested: true }]);
    expect(gatewayFetchMock).toHaveBeenCalledWith(
      "/gw/companion/sessions/session-1",
      { method: "GET" },
    );
  });

  test("archives through POST and preserves the acknowledgement", async () => {
    const payload = { session_id: "session-1", archived: true, revision: 8, receipt: "server" };
    gatewayFetchMock.mockImplementationOnce(async () => jsonResponse(payload));

    const result = await archiveCompanionSession("session-1");

    expect(result).toEqual(payload);
    expect(gatewayFetchMock).toHaveBeenCalledWith(
      "/gw/companion/sessions/session-1/archive",
      { method: "POST" },
    );
  });

  test("encodes each session id as one complete path segment", async () => {
    const sessionId = "team/session ?#%";
    const encoded = "team%2Fsession%20%3F%23%25";
    gatewayFetchMock
      .mockImplementationOnce(async () => jsonResponse({ session_id: sessionId }))
      .mockImplementationOnce(async () => jsonResponse({ session_id: sessionId, archived: true }));

    await getCompanionSession(sessionId);
    await archiveCompanionSession(sessionId);

    expect(gatewayFetchMock).toHaveBeenNthCalledWith(
      1,
      `/gw/companion/sessions/${encoded}`,
      { method: "GET" },
    );
    expect(gatewayFetchMock).toHaveBeenNthCalledWith(
      2,
      `/gw/companion/sessions/${encoded}/archive`,
      { method: "POST" },
    );
  });

  test("rejects HTTP failures with operation and status context", async () => {
    gatewayFetchMock
      .mockImplementationOnce(async () => jsonResponse({ detail: "unavailable" }, 503, "Service Unavailable"))
      .mockImplementationOnce(async () => jsonResponse({ detail: "missing" }, 404, "Not Found"))
      .mockImplementationOnce(async () => jsonResponse({ detail: "denied" }, 403, "Forbidden"));

    // The server's own words and the status; no route or transport wording.
    await expect(listCompanionSessions()).rejects.toMatchObject({ message: "unavailable", status: 503 });
    await expect(getCompanionSession("missing")).rejects.toMatchObject({ message: "missing", status: 404 });
    await expect(archiveCompanionSession("denied")).rejects.toMatchObject({ message: "denied", status: 403 });
  });

  test("a proxy's error page leaves nothing for the Details of the failure", async () => {
    gatewayFetchMock.mockImplementationOnce(async () => new Response(
      "<html><body><center><h1>502 Bad Gateway</h1></center></body></html>",
      { status: 502, statusText: "Bad Gateway", headers: { "Content-Type": "text/html" } },
    ));
    const cause = await listCompanionSessions().catch((error: unknown) => error);
    expect(describeFailure("The sessions could not be loaded", cause)).toEqual({
      sentence: "The sessions could not be loaded: the server is unreachable (502).",
      detail: "",
    });
  });

  test("rejects invalid JSON instead of returning an empty list", async () => {
    gatewayFetchMock.mockImplementationOnce(async () => new Response("{", { status: 200 }));

    await expect(listCompanionSessions()).rejects.toThrow(
      "Malformed companion session list response: invalid JSON",
    );
  });

  test("rejects malformed list rows and envelopes", async () => {
    gatewayFetchMock
      .mockImplementationOnce(async () => jsonResponse({ snapshots: [], count: 1 }))
      .mockImplementationOnce(async () => jsonResponse({ snapshots: [{ name: "no id" }], count: 1 }))
      .mockImplementationOnce(async () => jsonResponse({ sessions: [], count: 0 }));

    await expect(listCompanionSessions()).rejects.toThrow("matching integer count");
    await expect(listCompanionSessions()).rejects.toThrow("expected snapshots");
    await expect(listCompanionSessions()).rejects.toThrow("expected snapshots");
  });

  test("rejects malformed detail and archive payloads", async () => {
    gatewayFetchMock
      .mockImplementationOnce(async () => jsonResponse({ id: "wrong-field" }))
      .mockImplementationOnce(async () => jsonResponse({ session_id: "s1", archived: false }))
      .mockImplementationOnce(async () => jsonResponse(null));

    await expect(getCompanionSession("s1")).rejects.toThrow(
      "Malformed companion session detail response",
    );
    await expect(archiveCompanionSession("s1")).rejects.toThrow(
      "Malformed companion session archive response: expected archived to be true",
    );
    await expect(archiveCompanionSession("s1")).rejects.toThrow(
      "Malformed companion session archive response",
    );
  });
});
