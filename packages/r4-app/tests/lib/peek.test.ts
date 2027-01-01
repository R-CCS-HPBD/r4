/** lib/peek.ts: conversations are looked at one at a time and no stream is
 * held for it (UX review 2026-12-30, web-next-persona-10, review repair:
 * streams held for the list used up the browser's connections). */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { type PeekTiming, createPeeker } from "../../src/lib/peek";
import { type CommandResult, type StreamHandlers, type Transport, createConsoleStore, sessionView } from "../../src/ui";
import { Ops } from "../helpers";

const TIMING: PeekTiming = { settleMs: 500, timeoutMs: 8000, repeatMs: 30_000 };

/** A transport whose streams the test answers. */
function wire() {
  const live = new Map<string, StreamHandlers>();
  const opened: { sid: string; afterSeq: number }[] = [];
  const transport: Transport = {
    subscribe(sid, handlers, afterSeq) {
      opened.push({ sid, afterSeq: afterSeq ?? 0 });
      live.set(sid, handlers);
      handlers.status("connecting");
      return () => void live.delete(sid);
    },
    send: () => Promise.resolve<CommandResult>({ ok: true }),
    close: () => undefined,
  };
  /** The stream of `sid` opens and brings `ops`. */
  function deliver(sid: string, ops: readonly unknown[]): void {
    const handlers = live.get(sid);
    if (handlers === undefined) throw new Error(`no open stream for ${sid}`);
    handlers.status("open");
    if (ops.length > 0) handlers.ops([...ops]);
  }
  return { transport, opened, deliver, open: () => [...live.keys()], status: (sid: string, status: "retrying" | "closed") => live.get(sid)?.status(status) };
}

function setup(host: { current?: string; visible?: boolean } = {}) {
  const w = wire();
  const store = createConsoleStore(w.transport);
  const place = { current: host.current, visible: host.visible ?? true };
  const peeker = createPeeker(store, { current: () => place.current, visible: () => place.visible }, TIMING);
  return { ...w, store, peeker, place };
}

function waiting(sid: string): readonly unknown[] {
  return new Ops(sid, { title: `Work ${sid}` }).turn(10, "t1").ask(20, "a1", "Run it?").list;
}

function asks(store: ReturnType<typeof setup>["store"], sid: string): number {
  return sessionView(store.getState().view, sid)?.asks.order.length ?? 0;
}

describe("looking at conversations in the background", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  test("one stream at a time: opened, read, closed; the view stays; then the next", () => {
    const { peeker, open, deliver, store } = setup();
    peeker.want(["a", "b", "c"]);
    expect(open()).toEqual(["a"]);
    deliver("a", waiting("a"));
    // The state arrived: the stream stays for the settle time only.
    vi.advanceTimersByTime(TIMING.settleMs - 1);
    expect(open()).toEqual(["a"]);
    vi.advanceTimersByTime(1);
    expect(open()).toEqual(["b"]);
    expect(store.getState().streams.a).toBe("closed");
    expect(asks(store, "a")).toBe(1);
    deliver("b", new Ops("b", { title: "Work b" }).list);
    vi.advanceTimersByTime(TIMING.settleMs);
    expect(open()).toEqual(["c"]);
    deliver("c", new Ops("c", { title: "Work c" }).list);
    vi.advanceTimersByTime(TIMING.settleMs);
    // At rest nothing is open.
    expect(open()).toEqual([]);
    expect(asks(store, "a")).toBe(1);
  });

  test("a stream that brings nothing is closed after the timeout, one that closes by itself at once", () => {
    const { peeker, open, status } = setup();
    peeker.want(["a", "b", "c"]);
    status("a", "retrying");
    vi.advanceTimersByTime(TIMING.timeoutMs - 1);
    expect(open()).toEqual(["a"]);
    vi.advanceTimersByTime(1);
    expect(open()).toEqual(["b"]);
    status("b", "closed");
    expect(open()).toEqual(["c"]);
  });

  test("all are looked at again after the repeat time, resuming after what was read", () => {
    const { peeker, open, opened, deliver } = setup();
    peeker.want(["a"]);
    deliver("a", waiting("a"));
    vi.advanceTimersByTime(TIMING.settleMs);
    expect(open()).toEqual([]);
    vi.advanceTimersByTime(TIMING.repeatMs - 1);
    expect(open()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(open()).toEqual(["a"]);
    expect(opened.at(-1)).toEqual({ sid: "a", afterSeq: 3 });
    // A resume brings no snapshot: the stream being open is enough.
    deliver("a", []);
    vi.advanceTimersByTime(TIMING.settleMs);
    expect(open()).toEqual([]);
  });

  test("only a conversation new in the list is looked at when the list changes", () => {
    const { peeker, open, opened, deliver } = setup();
    peeker.want(["a"]);
    deliver("a", waiting("a"));
    vi.advanceTimersByTime(TIMING.settleMs);
    peeker.want(["a", "b"]);
    expect(open()).toEqual(["b"]);
    peeker.want(["a", "b"]);
    expect(opened.map((entry) => entry.sid)).toEqual(["a", "b"]);
  });

  test("nothing is looked at while the page is hidden; all of it when it is shown again", () => {
    const { peeker, open, deliver, place } = setup({ visible: false });
    peeker.want(["a", "b"]);
    vi.advanceTimersByTime(TIMING.repeatMs * 2);
    expect(open()).toEqual([]);
    place.visible = true;
    peeker.wake();
    expect(open()).toEqual(["a"]);
    deliver("a", waiting("a"));
    place.visible = false;
    vi.advanceTimersByTime(TIMING.settleMs);
    // The look under way ended; the next one waits for the page.
    expect(open()).toEqual([]);
    place.visible = true;
    peeker.wake();
    expect(open()).toEqual(["b"]);
  });

  test("the conversation on screen is not looked at, and a look never closes its stream", () => {
    const { peeker, open, deliver, place, store } = setup({ current: "a" });
    store.open("a");
    peeker.want(["a", "b"]);
    expect(open()).toEqual(["a", "b"]);
    // The user opens `b` while it is looked at: the stream is the page's now.
    place.current = "b";
    store.close("a");
    deliver("b", waiting("b"));
    vi.advanceTimersByTime(TIMING.settleMs);
    expect(open()).toEqual(["b"]);
    expect(store.getState().streams.b).toBe("open");
  });

  test("stop ends the look under way and every timer; want starts again", () => {
    const { peeker, open } = setup();
    peeker.want(["a", "b"]);
    peeker.stop();
    expect(open()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    peeker.want(["a"]);
    expect(open()).toEqual(["a"]);
    peeker.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
