import { afterEach, describe, expect, test, vi } from "vitest";

import { createPostMessageTransport } from "../../src/transport/post-message";
import {
  CLOSED,
  type Command,
  DEFAULT_TIMEOUT_MS,
  type MessageChannelLike,
  type StreamStatus,
  TIMEOUT,
} from "../../src/types";

class FakeChannel implements MessageChannelLike {
  posted: unknown[] = [];
  handlers: ((data: unknown) => void)[] = [];
  listens = 0;
  unlistens = 0;
  failPost = false;

  post(message: unknown): void {
    if (this.failPost) throw new Error("host gone");
    this.posted.push(message);
  }

  listen(handler: (data: unknown) => void): () => void {
    this.listens += 1;
    this.handlers.push(handler);
    return () => {
      this.unlistens += 1;
      this.handlers = this.handlers.filter((h) => h !== handler);
    };
  }

  deliver(data: unknown): void {
    for (const handler of [...this.handlers]) handler(data);
  }
}

function recorder() {
  const ops: unknown[][] = [];
  const statuses: StreamStatus[] = [];
  return { ops, statuses, handlers: { ops: (list: unknown[]) => ops.push(list), status: (s: StreamStatus) => statuses.push(s) } };
}

const stop: Command = { kind: "turn.stop", sid: "s1" };
const op1 = { v: 1, sid: "s1", seq: 1, at: 0, op: "session.patch", patch: {} };

afterEach(() => {
  vi.useRealTimers();
});

describe("createPostMessageTransport: streams", () => {
  test("listens once at creation", () => {
    const channel = new FakeChannel();
    createPostMessageTransport(channel);
    expect(channel.listens).toBe(1);
  });

  test("subscribe reports connecting and posts the subscription", () => {
    const channel = new FakeChannel();
    const transport = createPostMessageTransport(channel);
    const rec = recorder();
    transport.subscribe("s1", rec.handlers, 4);
    transport.subscribe("s2", recorder().handlers);
    expect(rec.statuses).toEqual(["connecting"]);
    expect(channel.posted).toEqual([
      { type: "r4.view.subscribe", sid: "s1", afterSeq: 4 },
      { type: "r4.view.subscribe", sid: "s2", afterSeq: 0 },
    ]);
  });

  test("ops and statuses reach the subscriber of their sid only", () => {
    const channel = new FakeChannel();
    const transport = createPostMessageTransport(channel);
    const a = recorder();
    const b = recorder();
    transport.subscribe("s1", a.handlers);
    transport.subscribe("s2", b.handlers);
    channel.deliver({ type: "r4.view.ops", sid: "s1", ops: [op1] });
    channel.deliver({ type: "r4.view.status", sid: "s2", status: "open" });
    channel.deliver({ type: "r4.view.ops", sid: "s9", ops: [op1] });
    expect(a.ops).toEqual([[op1]]);
    expect(b.ops).toEqual([]);
    expect(a.statuses).toEqual(["connecting"]);
    expect(b.statuses).toEqual(["connecting", "open"]);
  });

  test("malformed inbound messages are ignored", () => {
    const channel = new FakeChannel();
    const transport = createPostMessageTransport(channel);
    const rec = recorder();
    transport.subscribe("s1", rec.handlers);
    const junk: unknown[] = [
      null,
      "text",
      3,
      [],
      { type: "r4.view.ops", sid: "s1" },
      { type: "r4.view.ops", sid: "s1", ops: [] },
      { type: "r4.view.ops", sid: "s1", ops: "x" },
      { type: "r4.view.status", sid: "s1", status: "dancing" },
      { type: "r4.command.result", id: "c99", result: { ok: true } },
      { type: "other", sid: "s1" },
    ];
    for (const data of junk) expect(() => channel.deliver(data)).not.toThrow();
    expect(rec.ops).toEqual([]);
    expect(rec.statuses).toEqual(["connecting"]);
  });

  test("unsubscribe posts once and stops delivery", () => {
    const channel = new FakeChannel();
    const transport = createPostMessageTransport(channel);
    const rec = recorder();
    const off = transport.subscribe("s1", rec.handlers);
    off();
    off();
    channel.deliver({ type: "r4.view.ops", sid: "s1", ops: [op1] });
    expect(rec.ops).toEqual([]);
    expect(channel.posted).toEqual([
      { type: "r4.view.subscribe", sid: "s1", afterSeq: 0 },
      { type: "r4.view.unsubscribe", sid: "s1" },
    ]);
  });

  test("a second subscription replaces the first; the old unsubscribe does nothing", () => {
    const channel = new FakeChannel();
    const transport = createPostMessageTransport(channel);
    const first = recorder();
    const second = recorder();
    const offFirst = transport.subscribe("s1", first.handlers);
    transport.subscribe("s1", second.handlers, 2);
    offFirst();
    channel.deliver({ type: "r4.view.ops", sid: "s1", ops: [op1] });
    expect(first.ops).toEqual([]);
    expect(second.ops).toEqual([[op1]]);
    expect(channel.posted).toEqual([
      { type: "r4.view.subscribe", sid: "s1", afterSeq: 0 },
      { type: "r4.view.subscribe", sid: "s1", afterSeq: 2 },
    ]);
  });
});

describe("createPostMessageTransport: commands", () => {
  test("posts the command with ids c1, c2 and resolves on its result", async () => {
    const channel = new FakeChannel();
    const transport = createPostMessageTransport(channel);
    const first = transport.send(stop);
    const second = transport.send({ kind: "turn.send", sid: "s1", text: "hi" });
    expect(channel.posted).toEqual([
      { type: "r4.command", id: "c1", command: stop },
      { type: "r4.command", id: "c2", command: { kind: "turn.send", sid: "s1", text: "hi" } },
    ]);
    channel.deliver({ type: "r4.command.result", id: "c2", result: { ok: false, error: "busy" } });
    channel.deliver({ type: "r4.command.result", id: "c1", result: { ok: true, data: 1 } });
    await expect(first).resolves.toEqual({ ok: true, data: 1 });
    await expect(second).resolves.toEqual({ ok: false, error: "busy" });
  });

  test("a result without a boolean ok is malformed", async () => {
    const channel = new FakeChannel();
    const transport = createPostMessageTransport(channel);
    const pending = transport.send(stop);
    channel.deliver({ type: "r4.command.result", id: "c1", result: { done: true } });
    await expect(pending).resolves.toEqual({ ok: false, error: "malformed result" });
  });

  test("times out after timeoutMs; a late result is ignored", async () => {
    vi.useFakeTimers();
    const channel = new FakeChannel();
    const transport = createPostMessageTransport(channel, { timeoutMs: 50 });
    const pending = transport.send(stop);
    vi.advanceTimersByTime(49);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    vi.advanceTimersByTime(1);
    await expect(pending).resolves.toEqual({ ok: false, error: TIMEOUT });
    expect(() => channel.deliver({ type: "r4.command.result", id: "c1", result: { ok: true } })).not.toThrow();
  });

  test("the default timeout is DEFAULT_TIMEOUT_MS", async () => {
    vi.useFakeTimers();
    const transport = createPostMessageTransport(new FakeChannel());
    const pending = transport.send(stop);
    vi.advanceTimersByTime(DEFAULT_TIMEOUT_MS);
    await expect(pending).resolves.toEqual({ ok: false, error: TIMEOUT });
  });

  test("a throwing post resolves with its message", async () => {
    const channel = new FakeChannel();
    channel.failPost = true;
    const transport = createPostMessageTransport(channel);
    await expect(transport.send(stop)).resolves.toEqual({ ok: false, error: "host gone" });
  });

  test("close() settles pending commands, unlistens, and posts nothing", async () => {
    vi.useFakeTimers();
    const channel = new FakeChannel();
    const transport = createPostMessageTransport(channel);
    const rec = recorder();
    transport.subscribe("s1", rec.handlers);
    const pending = transport.send(stop);
    const before = channel.posted.length;
    transport.close();
    transport.close();
    await expect(pending).resolves.toEqual({ ok: false, error: CLOSED });
    expect(channel.unlistens).toBe(1);
    expect(channel.posted).toHaveLength(before);
    expect(vi.getTimerCount()).toBe(0);
    await expect(transport.send(stop)).resolves.toEqual({ ok: false, error: CLOSED });
    expect(channel.posted).toHaveLength(before);
  });
});
