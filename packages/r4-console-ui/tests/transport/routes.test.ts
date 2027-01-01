import { describe, expect, test } from "vitest";

import { commandRequest, eventsUrl, parseEventData, resultOf } from "../../src/transport/routes";

describe("eventsUrl", () => {
  test("joins base, encoded sid and the resume id", () => {
    expect(eventsUrl("/gw/companion/", "s 1", 7)).toBe("/gw/companion/sessions/s%201/events?last_event_id=7");
  });

  test("no query without a positive integer", () => {
    expect(eventsUrl("/gw/companion", "s1")).toBe("/gw/companion/sessions/s1/events");
    expect(eventsUrl("/gw/companion", "s1", 0)).toBe("/gw/companion/sessions/s1/events");
    expect(eventsUrl("/gw/companion", "s1", -3)).toBe("/gw/companion/sessions/s1/events");
    expect(eventsUrl("/gw/companion", "s1", 2.5)).toBe("/gw/companion/sessions/s1/events");
  });

  test("an empty base and a bare slash give a root path", () => {
    expect(eventsUrl("", "s1", 1)).toBe("/sessions/s1/events?last_event_id=1");
    expect(eventsUrl("/", "s1")).toBe("/sessions/s1/events");
    expect(eventsUrl("/api///", "s1")).toBe("/api/sessions/s1/events");
  });

  test("a sid with a slash or a query mark cannot leave its path segment", () => {
    expect(eventsUrl("", "../x?y=1#z")).toBe("/sessions/..%2Fx%3Fy%3D1%23z/events");
  });
});

describe("commandRequest", () => {
  const base = "/gw/companion/";

  test("turn.send appends to the session's queue", () => {
    expect(commandRequest(base, { kind: "turn.send", sid: "s1", text: "hello" })).toEqual({
      method: "POST",
      url: "/gw/companion/sessions/s1/queue",
      body: { action: "append", content: "hello" },
    });
  });

  test("turn.send to a Task has no route", () => {
    expect(commandRequest(base, { kind: "turn.send", sid: "s1", text: "go", taskId: "t/1" })).toBeUndefined();
  });

  test("turn.stop and venue.start are the venue verbs", () => {
    expect(commandRequest(base, { kind: "turn.stop", sid: "s1" })).toEqual({
      method: "POST",
      url: "/gw/companion/sessions/s1/venue/stop",
      body: {},
    });
    expect(commandRequest(base, { kind: "venue.start", sid: "s 1" })).toEqual({
      method: "POST",
      url: "/gw/companion/sessions/s%201/venue/start",
      body: {},
    });
  });

  test("venue.pause posts an empty body to the encoded session URL", () => {
    expect(commandRequest(base, { kind: "venue.pause", sid: "s 1" })).toEqual({
      method: "POST",
      url: "/gw/companion/sessions/s%201/venue/pause",
      body: {},
    });
  });

  test("venue.resume posts an empty body to the encoded session URL", () => {
    expect(commandRequest(base, { kind: "venue.resume", sid: "s 1" })).toEqual({
      method: "POST",
      url: "/gw/companion/sessions/s%201/venue/resume",
      body: {},
    });
  });

  test("an approval answer is its decision; the note is not sent", () => {
    const full = commandRequest(base, {
      kind: "ask.answer",
      sid: "s1",
      askId: "approval:7",
      askKind: "approval",
      optionId: "once",
      note: "use the venv",
    });
    expect(full).toEqual({
      method: "POST",
      url: "/gw/companion/sessions/s1/approvals/7/decision",
      body: { decision: "once" },
    });
    expect(
      commandRequest(base, { kind: "ask.answer", sid: "s1", askId: "approval:7", askKind: "approval", note: "x" }),
    ).toBeUndefined();
  });

  test("a question answer is the option, the note, or both", () => {
    const ask = { kind: "ask.answer", sid: "s1", askId: "question:q 1", askKind: "question" } as const;
    expect(commandRequest(base, { ...ask, note: "ak135" })).toEqual({
      method: "POST",
      url: "/gw/companion/sessions/s1/questions/q%201/answer",
      body: { answer: "ak135" },
    });
    expect(commandRequest(base, { ...ask, optionId: "yes", note: "both" })?.body).toEqual({ answer: "yes\nboth" });
    expect(commandRequest(base, ask)).toBeUndefined();
  });

  test("an Ask id without its kind prefix is used whole", () => {
    const request = commandRequest(base, { kind: "ask.answer", sid: "s1", askId: "a/2", askKind: "approval", optionId: "always" });
    expect(request?.url).toBe("/gw/companion/sessions/s1/approvals/a%2F2/decision");
  });

  test("ask.reject: an approval is rejected, a question dismissed, a plan gate has no route", () => {
    expect(commandRequest(base, { kind: "ask.reject", sid: "s1", askId: "approval:a2", askKind: "approval" })).toEqual({
      method: "POST",
      url: "/gw/companion/sessions/s1/approvals/a2/decision",
      body: { decision: "reject" },
    });
    expect(commandRequest(base, { kind: "ask.reject", sid: "s1", askId: "question:q2", askKind: "question" })).toEqual({
      method: "POST",
      url: "/gw/companion/sessions/s1/questions/q2/answer",
      body: { answer: null },
    });
    expect(commandRequest(base, { kind: "ask.reject", sid: "s1", askId: "plan:a2", askKind: "plan" })).toBeUndefined();
  });

  test("task.verb", () => {
    expect(commandRequest(base, { kind: "task.verb", sid: "s1", taskId: "job 1", verb: "stop" })).toEqual({
      method: "POST",
      url: "/gw/companion/sessions/s1/tasks/job%201/stop",
      body: {},
    });
  });

  test("session.resync is no request (the transport reconnects)", () => {
    expect(commandRequest(base, { kind: "session.resync", sid: "s1" })).toBeUndefined();
  });

  test("session.create sends the title as the name", () => {
    expect(commandRequest("", { kind: "session.create" })).toEqual({ method: "POST", url: "/sessions", body: {} });
    expect(commandRequest("", { kind: "session.create", project: "p1", title: "fit" })).toEqual({
      method: "POST",
      url: "/sessions",
      body: { name: "fit", project: "p1" },
    });
    expect(commandRequest("", { kind: "session.create", title: "fit" })?.body).toEqual({ name: "fit" });
  });

  test("session.archive posts an empty body to the encoded session URL", () => {
    expect(commandRequest("/gw/companion/", { kind: "session.archive", sid: "s 1" })).toEqual({
      method: "POST",
      url: "/gw/companion/sessions/s%201/archive",
      body: {},
    });
  });
});

describe("parseEventData", () => {
  const op = { v: 1, sid: "s1", seq: 1, at: 0, op: "session.patch", patch: {} };

  test("one object", () => {
    expect(parseEventData(JSON.stringify(op))).toEqual([op]);
  });

  test("an array keeps its objects only, in order", () => {
    const second = { ...op, seq: 2 };
    expect(parseEventData(JSON.stringify([op, 3, null, [op], "x", second]))).toEqual([op, second]);
  });

  test("anything else is empty and never throws", () => {
    for (const data of ["", "{", "3", '"text"', "true", "null", undefined, null, 4, { op: "x" }]) {
      expect(parseEventData(data)).toEqual([]);
    }
  });
});

describe("resultOf", () => {
  test("ok with an empty body", () => {
    expect(resultOf(true, 204, "")).toEqual({ ok: true });
    expect(resultOf(true, 200, "  \n")).toEqual({ ok: true });
  });

  test("ok with JSON, and with text", () => {
    expect(resultOf(true, 200, '{"id":"s9"}')).toEqual({ ok: true, data: { id: "s9" } });
    expect(resultOf(true, 200, "queued")).toEqual({ ok: true, data: "queued" });
  });

  test("error from the body's error, then detail, then the status", () => {
    expect(resultOf(false, 409, '{"error":"turn running","detail":"x"}')).toEqual({
      ok: false,
      status: 409,
      error: "turn running",
    });
    expect(resultOf(false, 403, '{"detail":"not a member"}')).toEqual({ ok: false, status: 403, error: "not a member" });
    expect(resultOf(false, 500, '{"error":""}')).toEqual({ ok: false, status: 500, error: "HTTP 500" });
    expect(resultOf(false, 502, "<html>bad gateway</html>")).toEqual({ ok: false, status: 502, error: "HTTP 502" });
    expect(resultOf(false, 404, '{"error":{"code":1}}')).toEqual({ ok: false, status: 404, error: "HTTP 404" });
  });

  test("r4 web's error object gives its message", () => {
    const body = '{"error":{"code":"question_closed","message":"question is not open"},"detail":"question is not open"}';
    expect(resultOf(false, 409, body)).toEqual({ ok: false, status: 409, error: "question is not open" });
  });
});
