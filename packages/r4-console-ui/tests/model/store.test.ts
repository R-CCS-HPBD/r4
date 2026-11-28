import { describe, expect, test } from "vitest";

import { emptyViewState, expectSnapshot, sessionView } from "../../src/core";
import { createConsoleStore, gapSessions, ingest, initialConsole, withStream } from "../../src/model/store";
import type { Command, CommandResult, StreamHandlers, Transport } from "../../src/types";
import { Ops, fold } from "../ops";

class FakeTransport implements Transport {
  subs: { sid: string; handlers: StreamHandlers; afterSeq?: number; active: boolean }[] = [];
  sent: Command[] = [];
  closed = 0;

  subscribe(sid: string, handlers: StreamHandlers, afterSeq?: number) {
    const sub = { sid, handlers, afterSeq, active: true };
    this.subs.push(sub);
    return () => {
      sub.active = false;
    };
  }

  async send(command: Command): Promise<CommandResult> {
    this.sent.push(command);
    return { ok: true };
  }

  close(): void {
    this.closed += 1;
  }

  last(sid: string) {
    const found = [...this.subs].reverse().find((sub) => sub.sid === sid);
    if (!found) throw new Error(`no subscription for ${sid}`);
    return found;
  }
}

describe("pure helpers", () => {
  test("initialConsole", () => {
    expect(initialConsole()).toEqual({ view: emptyViewState(), streams: {} });
  });

  test("gapSessions lists stale sessions with lastSeq > 0 only", () => {
    const ok = new Ops("a").turn(1, "t1");
    const gap = new Ops("b").turn(1, "t1").skip().turn(2, "t2");
    let view = fold(ok, gap);
    view = expectSnapshot(view, "c");
    expect(gapSessions(view)).toEqual(["b"]);
  });

  test("ingest folds ops and reports new gaps", () => {
    const log = new Ops("a").turn(1, "t1");
    const first = ingest(initialConsole(), log.list);
    expect(first.gaps).toEqual([]);
    expect(sessionView(first.state.view, "a")?.lastSeq).toBe(2);
    log.skip().turn(2, "t2");
    const second = ingest(first.state, log.list.slice(2));
    expect(second.gaps).toEqual(["a"]);
    const again = ingest(second.state, [{ v: 1, sid: "a", seq: 9, at: 0, op: "session.patch", patch: {} }]);
    expect(again.gaps).toEqual([]);
  });

  test("ingest keeps the state object when nothing changed", () => {
    const state = initialConsole();
    expect(ingest(state, []).state).toBe(state);
    expect(ingest(state, [{ junk: true }]).state).toBe(state);
  });

  test("withStream sets one status and keeps the object when unchanged", () => {
    const state = withStream(initialConsole(), "a", "open");
    expect(state.streams).toEqual({ a: "open" });
    expect(withStream(state, "a", "open")).toBe(state);
    expect(withStream(state, "b", "retrying").streams).toEqual({ a: "open", b: "retrying" });
  });
});

describe("createConsoleStore", () => {
  test("open subscribes from 0 for an unknown session and expects a snapshot", () => {
    const transport = new FakeTransport();
    const store = createConsoleStore(transport);
    store.open("a");
    store.open("a");
    expect(transport.subs).toHaveLength(1);
    expect(transport.subs[0]?.afterSeq ?? 0).toBe(0);
    expect(sessionView(store.getState().view, "a")?.stale).toBe(true);
  });

  test("re-opening a session that already waits for its snapshot runs no listener", () => {
    const transport = new FakeTransport();
    const initial = { view: expectSnapshot(emptyViewState(), "a"), streams: {} };
    const store = createConsoleStore(transport, initial);
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store.open("a");
    expect(transport.subs).toHaveLength(1);
    expect(store.getState()).toBe(initial);
    expect(calls).toBe(0);
  });

  test("ops reach the state and the listeners", () => {
    const transport = new FakeTransport();
    const store = createConsoleStore(transport);
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store.open("a");
    const before = calls;
    transport.last("a").handlers.ops(new Ops("a").turn(1, "t1").list);
    expect(calls).toBe(before + 1);
    expect(sessionView(store.getState().view, "a")?.turns.order).toEqual(["t1"]);
  });

  test("a known, healthy session resumes after its last seq", () => {
    const transport = new FakeTransport();
    const initial = { view: fold(new Ops("a").turn(1, "t1")), streams: {} };
    const store = createConsoleStore(transport, initial);
    store.open("a");
    expect(transport.last("a").afterSeq).toBe(2);
    expect(store.getState()).toBe(initial);
  });

  test("a reset lets the next snapshot apply whatever its seq (restarted emitter)", () => {
    const transport = new FakeTransport();
    const initial = { view: fold(new Ops("a").turn(1, "t1").turn(2, "t2")), streams: {} };
    const store = createConsoleStore(transport, initial);
    store.open("a");
    const sub = transport.last("a");
    sub.handlers.ops(new Ops("a", {}, 1).list);
    expect(sessionView(store.getState().view, "a")?.turns.order).toEqual(["t1", "t2"]);
    sub.handlers.reset?.();
    expect(sessionView(store.getState().view, "a")?.stale).toBe(true);
    sub.handlers.ops(new Ops("a", {}, 1).list);
    const session = sessionView(store.getState().view, "a");
    expect(session?.stale).toBe(false);
    expect(session?.lastSeq).toBe(1);
  });

  test("a gap sends one resync until the session heals", () => {
    const transport = new FakeTransport();
    const store = createConsoleStore(transport);
    store.open("a");
    const log = new Ops("a").turn(1, "t1");
    const sub = transport.last("a");
    sub.handlers.ops(log.list);
    log.skip().turn(2, "t2").turn(3, "t3");
    sub.handlers.ops(log.list.slice(2, 3));
    sub.handlers.ops(log.list.slice(3));
    expect(transport.sent).toEqual([{ kind: "session.resync", sid: "a" }]);
    const healed = new Ops("a", {}, 10);
    sub.handlers.ops(healed.list);
    expect(sessionView(store.getState().view, "a")?.stale).toBe(false);
    const again = new Ops("a", {}, 11).skip(3).turn(5, "t9");
    sub.handlers.ops(again.list.slice(1));
    expect(transport.sent).toEqual([
      { kind: "session.resync", sid: "a" },
      { kind: "session.resync", sid: "a" },
    ]);
  });

  test("status updates the stream map; an unchanged status runs no listener", () => {
    const transport = new FakeTransport();
    const store = createConsoleStore(transport);
    store.open("a");
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    const sub = transport.last("a");
    sub.handlers.status("open");
    sub.handlers.status("open");
    expect(store.getState().streams.a).toBe("open");
    expect(calls).toBe(1);
  });

  test("listeners run in order and can unsubscribe", () => {
    const transport = new FakeTransport();
    const store = createConsoleStore(transport);
    const seen: string[] = [];
    store.subscribe(() => seen.push("first"));
    const off = store.subscribe(() => seen.push("second"));
    store.open("a");
    transport.last("a").handlers.status("open");
    off();
    transport.last("a").handlers.status("retrying");
    expect(seen.slice(-3)).toEqual(["first", "second", "first"]);
  });

  test("close cancels the subscription and marks the stream closed", () => {
    const transport = new FakeTransport();
    const store = createConsoleStore(transport);
    store.open("a");
    store.close("a");
    expect(transport.subs[0]?.active).toBe(false);
    expect(store.getState().streams.a).toBe("closed");
    store.open("a");
    expect(transport.subs).toHaveLength(2);
  });

  test("send goes to the transport", async () => {
    const transport = new FakeTransport();
    const store = createConsoleStore(transport);
    await expect(store.send({ kind: "turn.stop", sid: "a" })).resolves.toEqual({ ok: true });
    expect(transport.sent).toEqual([{ kind: "turn.stop", sid: "a" }]);
  });

  test("dispose cancels everything and freezes the state, without closing the transport", () => {
    const transport = new FakeTransport();
    const store = createConsoleStore(transport);
    store.open("a");
    store.open("b");
    const sub = transport.last("a");
    store.dispose();
    expect(transport.subs.every((s) => !s.active)).toBe(true);
    expect(transport.closed).toBe(0);
    const frozen = store.getState();
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    sub.handlers.ops(new Ops("a").list);
    sub.handlers.status("open");
    store.open("c");
    store.close("b");
    expect(store.getState()).toBe(frozen);
    expect(calls).toBe(0);
    expect(transport.subs).toHaveLength(2);
  });
});
