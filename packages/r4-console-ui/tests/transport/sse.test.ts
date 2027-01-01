import { describe, expect, test } from "vitest";

import { NO_ROUTE, NOT_SUBSCRIBED, createSseTransport } from "../../src/transport/sse";
import { CLOSED, type EventSourceLike, type FetchLike, type ResponseLike, type StreamStatus } from "../../src/types";

class FakeSource implements EventSourceLike {
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown; lastEventId?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readyState = 0;
  closed = 0;

  constructor(readonly url: string) {}

  close(): void {
    this.closed += 1;
    this.readyState = 2;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  message(data: unknown): void {
    this.onmessage?.({ data });
  }

  error(readyState: number): void {
    this.readyState = readyState;
    this.onerror?.({});
  }

  readonly named = new Map<string, ((event: { data: unknown }) => void)[]>();

  addEventListener(type: string, listener: (event: { data: unknown }) => void): void {
    this.named.set(type, [...(this.named.get(type) ?? []), listener]);
  }

  emit(type: string, data: unknown = "{}"): void {
    for (const listener of this.named.get(type) ?? []) listener({ data });
  }
}

interface Call {
  url: string;
  init: Parameters<FetchLike>[1];
}

function response(ok: boolean, status: number, body: string): ResponseLike {
  return { ok, status, text: async () => body };
}

function setup(reply: (call: Call) => Promise<ResponseLike> = async () => response(true, 200, "")) {
  const sources: FakeSource[] = [];
  const calls: Call[] = [];
  const transport = createSseTransport({
    base: "/gw/companion/",
    headers: { "X-Project-ID": "p1" },
    eventSource: (url) => {
      const source = new FakeSource(url);
      sources.push(source);
      return source;
    },
    fetch: (url, init) => {
      const call = { url, init };
      calls.push(call);
      return reply(call);
    },
  });
  return { transport, sources, calls };
}

function recorder() {
  const ops: unknown[][] = [];
  const statuses: StreamStatus[] = [];
  return { ops, statuses, handlers: { ops: (list: unknown[]) => ops.push(list), status: (s: StreamStatus) => statuses.push(s) } };
}

const op1 = { v: 1, sid: "s1", seq: 1, at: 0, op: "session.patch", patch: {} };

describe("createSseTransport: subscribe", () => {
  test("opens the events URL and reports connecting, then open", () => {
    const { transport, sources } = setup();
    const rec = recorder();
    transport.subscribe("s1", rec.handlers, 5);
    expect(sources.map((s) => s.url)).toEqual(["/gw/companion/sessions/s1/events?last_event_id=5"]);
    expect(rec.statuses).toEqual(["connecting"]);
    sources[0]?.open();
    expect(rec.statuses).toEqual(["connecting", "open"]);
  });

  test("without afterSeq the URL has no query", () => {
    const { transport, sources } = setup();
    transport.subscribe("s1", recorder().handlers);
    expect(sources[0]?.url).toBe("/gw/companion/sessions/s1/events");
  });

  test("delivers parsed ops; skips messages with none", () => {
    const { transport, sources } = setup();
    const rec = recorder();
    transport.subscribe("s1", rec.handlers);
    const source = sources[0] as FakeSource;
    source.message(JSON.stringify(op1));
    source.message("not json");
    source.message(JSON.stringify([]));
    source.message(JSON.stringify([op1, { ...op1, seq: 2 }]));
    expect(rec.ops).toEqual([[op1], [op1, { ...op1, seq: 2 }]]);
  });

  test("an error while the browser retries is retrying; a closed source is closed", () => {
    const { transport, sources } = setup();
    const rec = recorder();
    transport.subscribe("s1", rec.handlers);
    const source = sources[0] as FakeSource;
    source.error(0);
    source.error(2);
    expect(rec.statuses).toEqual(["connecting", "retrying", "closed"]);
  });

  test("unsubscribe closes the source once and silences the handlers", () => {
    const { transport, sources } = setup();
    const rec = recorder();
    const stop = transport.subscribe("s1", rec.handlers);
    const source = sources[0] as FakeSource;
    stop();
    stop();
    expect(source.closed).toBe(1);
    source.open();
    source.message(JSON.stringify(op1));
    source.error(0);
    expect(rec.ops).toEqual([]);
    expect(rec.statuses).toEqual(["connecting"]);
  });

  test("a second subscription to the same sid replaces the first", () => {
    const { transport, sources } = setup();
    const first = recorder();
    const second = recorder();
    transport.subscribe("s1", first.handlers);
    transport.subscribe("s1", second.handlers, 3);
    expect(sources).toHaveLength(2);
    expect(sources[0]?.closed).toBe(1);
    sources[0]?.message(JSON.stringify(op1));
    sources[1]?.message(JSON.stringify(op1));
    expect(first.ops).toEqual([]);
    expect(second.ops).toEqual([[op1]]);
  });

  test("two sids keep two streams", () => {
    const { transport, sources } = setup();
    const a = recorder();
    const b = recorder();
    transport.subscribe("a", a.handlers);
    transport.subscribe("b", b.handlers);
    sources[1]?.message(JSON.stringify(op1));
    expect(a.ops).toEqual([]);
    expect(b.ops).toEqual([[op1]]);
    expect(sources[0]?.closed).toBe(0);
  });

  test("close() closes every source; later subscribes do nothing", () => {
    const { transport, sources } = setup();
    transport.subscribe("a", recorder().handlers);
    transport.subscribe("b", recorder().handlers);
    transport.close();
    expect(sources.map((s) => s.closed)).toEqual([1, 1]);
    const late = recorder();
    const stop = transport.subscribe("c", late.handlers);
    expect(sources).toHaveLength(2);
    expect(late.statuses).toEqual([]);
    expect(() => stop()).not.toThrow();
  });
});

describe("createSseTransport: send", () => {
  test("POSTs the command's request as JSON, same-origin, with the headers", async () => {
    const { transport, calls } = setup(async () => response(true, 200, '{"queued":true}'));
    const result = await transport.send({ kind: "turn.send", sid: "s1", text: "hello" });
    expect(result).toEqual({ ok: true, data: { queued: true } });
    expect(calls).toHaveLength(1);
    const call = calls[0] as Call;
    expect(call.url).toBe("/gw/companion/sessions/s1/queue");
    expect(call.init.method).toBe("POST");
    expect(call.init.credentials).toBe("same-origin");
    expect(call.init.headers).toEqual({ "content-type": "application/json", "X-Project-ID": "p1" });
    expect(JSON.parse(call.init.body)).toEqual({ action: "append", content: "hello" });
  });

  test("session.archive sends an empty POST with same-origin credentials and returns the acknowledgement", async () => {
    const { transport, calls } = setup(async () =>
      response(true, 200, '{"session_id":"s 1","archived":true}'),
    );
    const result = await transport.send({ kind: "session.archive", sid: "s 1" });
    expect(result).toEqual({ ok: true, data: { session_id: "s 1", archived: true } });
    expect(calls).toHaveLength(1);
    const call = calls[0] as Call;
    expect(call.url).toBe("/gw/companion/sessions/s%201/archive");
    expect(call.init).toEqual({
      method: "POST",
      headers: { "content-type": "application/json", "X-Project-ID": "p1" },
      body: "{}",
      credentials: "same-origin",
    });
  });

  test("session.archive returns the server's error result", async () => {
    const { transport, calls } = setup(async () =>
      response(false, 502, '{"error":{"code":"archive_failed","message":"bridge did not archive the session"}}'),
    );
    await expect(transport.send({ kind: "session.archive", sid: "s1" })).resolves.toEqual({
      ok: false,
      status: 502,
      error: "bridge did not archive the session",
    });
    expect(calls).toHaveLength(1);
  });

  test("an HTTP error is a result, not a rejection", async () => {
    const { transport } = setup(async () => response(false, 403, '{"detail":"not a member"}'));
    await expect(transport.send({ kind: "turn.stop", sid: "s1" })).resolves.toEqual({
      ok: false,
      status: 403,
      error: "not a member",
    });
  });

  test("a network failure is a result with the error's message", async () => {
    const { transport } = setup(async () => {
      throw new Error("network down");
    });
    await expect(transport.send({ kind: "turn.stop", sid: "s1" })).resolves.toEqual({ ok: false, error: "network down" });
  });

  test("a failing body read is a result too", async () => {
    const { transport } = setup(async () => ({
      ok: true,
      status: 200,
      text: async () => {
        throw new Error("aborted");
      },
    }));
    await expect(transport.send({ kind: "turn.stop", sid: "s1" })).resolves.toEqual({ ok: false, error: "aborted" });
  });

  test("after close() no fetch is made", async () => {
    const { transport, calls } = setup();
    transport.close();
    await expect(transport.send({ kind: "turn.stop", sid: "s1" })).resolves.toEqual({ ok: false, error: CLOSED });
    expect(calls).toHaveLength(0);
  });
});

describe("createSseTransport: the web contract's named events and resync", () => {
  function resettable() {
    const rec = recorder();
    const resets: number[] = [];
    return { rec, resets, handlers: { ...rec.handlers, reset: () => resets.push(1) } };
  }

  test("event: reset calls handlers.reset", () => {
    const { transport, sources } = setup();
    const { resets, handlers } = resettable();
    transport.subscribe("s1", handlers, 3);
    sources[0]?.emit("reset", '{"reason":"resync"}');
    expect(resets).toHaveLength(1);
  });

  test("event: end closes the stream and reports closed", () => {
    const { transport, sources } = setup();
    const { rec, handlers } = resettable();
    transport.subscribe("s1", handlers);
    sources[0]?.emit("end", '{"reason":"not_found"}');
    expect(sources[0]?.closed).toBe(1);
    expect(rec.statuses).toEqual(["connecting", "closed"]);
    sources[0]?.emit("reset");
    expect(rec.statuses).toEqual(["connecting", "closed"]);
  });

  test("session.resync reopens the stream with no resume id and no POST", async () => {
    const { transport, sources, calls } = setup();
    const { rec, resets, handlers } = resettable();
    transport.subscribe("s1", handlers, 9);
    await expect(transport.send({ kind: "session.resync", sid: "s1" })).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(0);
    expect(resets).toHaveLength(1);
    expect(sources.map((s) => s.url)).toEqual([
      "/gw/companion/sessions/s1/events?last_event_id=9",
      "/gw/companion/sessions/s1/events",
    ]);
    expect(sources[0]?.closed).toBe(1);
    sources[1]?.message(JSON.stringify(op1));
    expect(rec.ops).toEqual([[op1]]);
  });

  test("the first Unsubscribe also ends the stream a resync reopened", async () => {
    const { transport, sources } = setup();
    const stop = transport.subscribe("s1", resettable().handlers);
    await transport.send({ kind: "session.resync", sid: "s1" });
    stop();
    expect(sources[1]?.closed).toBe(1);
    await expect(transport.send({ kind: "session.resync", sid: "s1" })).resolves.toEqual({
      ok: false,
      error: NOT_SUBSCRIBED,
    });
  });

  test("a command with no HTTP route makes no fetch", async () => {
    const { transport, calls } = setup();
    const result = await transport.send({ kind: "ask.reject", sid: "s1", askId: "plan:g", askKind: "plan" });
    expect(result).toEqual({ ok: false, error: NO_ROUTE });
    expect(calls).toHaveLength(0);
  });
});
