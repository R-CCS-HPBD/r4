/** lib/api.ts (task ux-w2-03): the non-stream calls. */

import { describe, expect, test, vi } from "vitest";

import { errorMessage, listArchived, listSessions, loadAuth, logout, parseSessionList } from "../../src/lib/api";
import { API_BASE, type ApiFetch, type AuthSession } from "../../src/types";

type Init = Parameters<ApiFetch>[1];

function answer(status: number, body: string) {
  return { ok: status >= 200 && status < 300, status, text: () => Promise.resolve(body) };
}

function fetchOf(status: number, body: string) {
  const calls: { url: string; init: Init }[] = [];
  const fetch: ApiFetch = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve(answer(status, body));
  };
  return { fetch, calls };
}

const failing: ApiFetch = () => Promise.reject(new Error("network down"));

const SESSION: AuthSession = {
  user: "u",
  email: "",
  admin: false,
  project: "p",
  memberships: [],
  membershipMode: "token",
  expiresAt: null,
  local: false,
};

describe("api", () => {
  test.each([
    [403, '{"detail":"not a member"}', "not a member"],
    [500, '{"error":{"code":"x","message":"bridge down"}}', "bridge down"],
    [400, '{"error":"bad id"}', "bad id"],
    [404, "not found", "HTTP 404"],
    [502, "", "HTTP 502"],
    [500, '{"detail":{"msg":"structured"}}', "HTTP 500"],
    [500, "[1,2]", "HTTP 500"],
    [500, "null", "HTTP 500"],
  ])("errorMessage(%i, %j) is %j", (status, body, text) => {
    expect(errorMessage(status, body)).toBe(text);
  });

  test("errorMessage cuts a long message to 200 characters", () => {
    expect(errorMessage(400, JSON.stringify({ detail: "x".repeat(500) }))).toBe("x".repeat(200));
  });

  test("parseSessionList reads the hosted rows", () => {
    const json = {
      snapshots: [
        {
          session_id: "s1",
          name: "Notes",
          updated_at: "2026-11-27T10:00:00+00:00",
          venue: "front",
          state: "ongoing",
          archived_at: "",
          revision: 3,
        },
        { session_id: "s2", name: null, updated_at: 1_800_000_000, venue: 4, state: null },
        { session_id: "", name: "no id" },
        { name: "no id either" },
        "not a row",
        { session_id: "s3", updated_at: "not a date" },
        { session_id: "s4", updated_at: Number.NaN },
      ],
      count: 7,
    };
    expect(parseSessionList(json)).toEqual([
      { sid: "s1", title: "Notes", state: "ongoing", venue: "front", updatedAt: Date.UTC(2026, 10, 27, 10, 0, 0) },
      { sid: "s2", title: "", state: "", venue: "", updatedAt: 1_800_000_000_000 },
      { sid: "s3", title: "", state: "", venue: "", updatedAt: 0 },
      { sid: "s4", title: "", state: "", venue: "", updatedAt: 0 },
    ]);
  });

  test("parseSessionList: a row with an archive stamp is archived, whatever its run state (web-next-rubric-15)", () => {
    const json = { snapshots: [{ session_id: "s1", name: "Notes", state: "stopped", archived_at: "2026-12-30T09:00:00+00:00" }] };
    expect(parseSessionList(json).map((row) => row.state)).toEqual(["archived"]);
  });

  test("parseSessionList of anything else is empty", () => {
    for (const json of [null, "x", [], {}, { snapshots: {} }, { snapshots: "x" }]) {
      expect(parseSessionList(json)).toEqual([]);
    }
  });

  test("loadAuth: signed in", async () => {
    const { fetch, calls } = fetchOf(200, '{"user_id":"u"}');
    const parse = vi.fn(() => SESSION);
    expect(await loadAuth(fetch, parse, { "X-Project-ID": "p" })).toEqual({ kind: "signed-in", session: SESSION });
    expect(parse).toHaveBeenCalledWith({ user_id: "u" });
    expect(calls).toEqual([
      {
        url: "/auth/session",
        init: { method: "GET", headers: { accept: "application/json", "X-Project-ID": "p" }, credentials: "same-origin" },
      },
    ]);
  });

  test("loadAuth: headers default to none", async () => {
    const { fetch, calls } = fetchOf(200, "{}");
    await loadAuth(fetch, () => SESSION);
    expect(calls[0]?.init.headers).toEqual({ accept: "application/json" });
  });

  test("loadAuth forwards an optional AbortSignal", async () => {
    const { fetch, calls } = fetchOf(200, '{"user_id":"u"}');
    const controller = new AbortController();
    await loadAuth(fetch, () => SESSION, {}, controller.signal);
    expect(calls[0]?.init.signal).toBe(controller.signal);
  });

  test("loadAuth: 401 is signed out", async () => {
    const { fetch } = fetchOf(401, '{"detail":"No session"}');
    expect(await loadAuth(fetch, () => SESSION)).toEqual({ kind: "signed-out" });
  });

  test("loadAuth: an answer that is not a session", async () => {
    expect(await loadAuth(fetchOf(200, "<html>").fetch, () => SESSION)).toEqual({
      kind: "error",
      message: "unreadable session answer",
    });
    expect(await loadAuth(fetchOf(200, "{}").fetch, () => null)).toEqual({ kind: "error", message: "unreadable session answer" });
  });

  test("loadAuth: another refusal carries the server's text", async () => {
    expect(await loadAuth(fetchOf(403, '{"detail":"not a member of project p"}').fetch, () => SESSION)).toEqual({
      kind: "error",
      message: "not a member of project p",
    });
  });

  test("loadAuth: a network error", async () => {
    expect(await loadAuth(failing, () => SESSION)).toEqual({ kind: "error", message: "network down" });
    const odd: ApiFetch = () => Promise.reject("plain");
    expect(await loadAuth(odd, () => SESSION)).toEqual({ kind: "error", message: "plain" });
  });

  test("logout posts {} same-origin", async () => {
    const { fetch, calls } = fetchOf(204, "");
    expect(await logout(fetch)).toBe(true);
    expect(calls).toEqual([
      {
        url: "/auth/logout",
        init: { method: "POST", headers: { "content-type": "application/json" }, body: "{}", credentials: "same-origin" },
      },
    ]);
  });

  test("logout forwards an optional AbortSignal", async () => {
    const { fetch, calls } = fetchOf(204, "");
    const controller = new AbortController();
    expect(await logout(fetch, controller.signal)).toBe(true);
    expect(calls[0]?.init.signal).toBe(controller.signal);
  });

  test("logout: refused or failed is false", async () => {
    expect(await logout(fetchOf(403, "").fetch)).toBe(false);
    expect(await logout(failing)).toBe(false);
  });

  test("listSessions asks the console base with the project header", async () => {
    const { fetch, calls } = fetchOf(200, '{"snapshots":[{"session_id":"s1","name":"A"}],"count":1}');
    const result = await listSessions(fetch, { "X-Project-ID": "p" });
    expect(result).toEqual({ ok: true, sessions: [{ sid: "s1", title: "A", state: "", venue: "", updatedAt: 0 }] });
    expect(calls).toEqual([
      {
        url: "/gw/companion/sessions?limit=50",
        init: { method: "GET", headers: { accept: "application/json", "X-Project-ID": "p" }, credentials: "same-origin" },
      },
    ]);
  });

  test("listSessions forwards an optional AbortSignal", async () => {
    const { fetch, calls } = fetchOf(200, '{"snapshots":[]}');
    const controller = new AbortController();
    await listSessions(fetch, {}, API_BASE, controller.signal);
    expect(calls[0]?.init.signal).toBe(controller.signal);
  });

  test("listSessions: another base, trailing slash dropped", async () => {
    const { fetch, calls } = fetchOf(200, '{"snapshots":[]}');
    await listSessions(fetch, {}, "/other/");
    expect(calls[0]?.url).toBe("/other/sessions?limit=50");
  });

  test("listArchived asks for the archived rows and returns only those (r4 web answers with its whole list)", async () => {
    const body = { snapshots: [{ session_id: "s1", state: "stopped", archived_at: "" }, { session_id: "s2", name: "Old", state: "stopped", archived_at: "2026-12-30T09:00:00+00:00" }, { session_id: "s3", state: "archived" }] };
    const { fetch, calls } = fetchOf(200, JSON.stringify(body));
    const result = await listArchived(fetch, { "X-Project-ID": "p" });
    expect(calls[0]?.url).toBe("/gw/companion/sessions?limit=50&state=archived&include_archived=true");
    expect(result.ok && result.sessions.map((row) => row.sid)).toEqual(["s2", "s3"]);
    expect(await listArchived(fetchOf(403, '{"detail":"forbidden"}').fetch)).toEqual({ ok: false, error: "forbidden", status: 403 });
  });

  test("listSessions: refusals and failures", async () => {
    expect(await listSessions(fetchOf(200, "nope").fetch)).toEqual({ ok: false, error: "unreadable session list" });
    expect(await listSessions(fetchOf(403, '{"detail":"forbidden"}').fetch)).toEqual({ ok: false, error: "forbidden", status: 403 });
    expect(await listSessions(failing)).toEqual({ ok: false, error: "network down" });
  });
});
