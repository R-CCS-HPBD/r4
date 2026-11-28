/** The session list as the shell holds it (task s5-07): refresh and rename
 * over a request port; no method throws or rejects. */

import { describe, expect, it } from "bun:test";
import { type FeedOptions, SessionsFeed, failureText } from "../../src/shell2/sessions/feed";
import { type SessionEntry, LIST_LIMIT, LIST_TIMEOUT_MS, REFRESH_MIN_MS } from "../../src/shell2/sessions/types";
import { T0, entry } from "./helpers";

interface Call {
  method: string;
  params: Record<string, unknown> | undefined;
  timeoutMs: number | undefined;
  resolve(value: unknown): void;
  reject(err: unknown): void;
}

/** A request port the test answers by hand, a parser that reads
 * `reply.entries`, a clock the test moves, and a change counter. */
function rig(over: Partial<FeedOptions> = {}) {
  const calls: Call[] = [];
  const time = { at: T0 };
  const seen = { changes: 0 };
  const request: FeedOptions["request"] = (method, params, timeoutMs) =>
    new Promise((resolve, reject) => {
      calls.push({ method, params, timeoutMs, resolve, reject });
    });
  const parse = (reply: unknown): SessionEntry[] => (reply as { entries: SessionEntry[] }).entries;
  const feed = new SessionsFeed({ request, parse, now: () => time.at, onChange: () => (seen.changes += 1), ...over });
  return { feed, calls, time, seen };
}

function last(calls: Call[]): Call {
  const call = calls.at(-1);
  if (!call) throw new Error("no request was made");
  return call;
}

const LIST = [entry("a", { title: "alpha" }), entry("b", { title: "beta" })];

describe("failureText", () => {
  it("is the first line of the message, trimmed", () => {
    expect(failureText(new Error("  bridge gone \n at line 3"))).toBe("bridge gone");
    expect(failureText("plain text\nmore")).toBe("plain text");
    expect(failureText(42)).toBe("42");
    expect(failureText(new Error(""))).toBe("");
  });
});

describe("a new feed", () => {
  it("is empty and has sent nothing", () => {
    const { feed, calls, seen } = rig();
    expect(feed.entries()).toEqual([]);
    expect(feed.error()).toBe("");
    expect(feed.loadedAt()).toBeUndefined();
    expect(feed.loading()).toBe(false);
    expect(calls).toHaveLength(0);
    expect(seen.changes).toBe(0);
  });

  it("works without a clock and without onChange", async () => {
    const { calls } = rig();
    const feed = new SessionsFeed({ request: (method) => (calls.push({ method } as Call), Promise.resolve({ entries: LIST })), parse: (reply) => (reply as { entries: SessionEntry[] }).entries });
    const before = Date.now();
    await feed.refresh();
    expect(feed.entries()).toEqual(LIST);
    expect(feed.loadedAt()).toBeGreaterThanOrEqual(before);
  });
});

describe("refresh", () => {
  it("asks the bridge for the list", async () => {
    const { feed, calls, time, seen } = rig();
    const done = feed.refresh();
    expect(calls).toHaveLength(1);
    expect(last(calls).method).toBe("list_sessions");
    expect(last(calls).params).toEqual({ limit: LIST_LIMIT });
    expect(last(calls).timeoutMs).toBe(LIST_TIMEOUT_MS);
    expect(feed.loading()).toBe(true);
    expect(seen.changes).toBe(1);
    time.at = T0 + 250;
    last(calls).resolve({ entries: LIST });
    await done;
    expect(feed.entries()).toEqual(LIST);
    expect(feed.error()).toBe("");
    expect(feed.loadedAt()).toBe(T0 + 250);
    expect(feed.loading()).toBe(false);
    expect(seen.changes).toBe(2);
  });

  it("calls while one is in flight share it and send nothing", async () => {
    const { feed, calls } = rig();
    const first = feed.refresh();
    const second = feed.refresh();
    const forced = feed.refresh(true);
    expect(second).toBe(first);
    expect(forced).toBe(first);
    expect(calls).toHaveLength(1);
    last(calls).resolve({ entries: LIST });
    await Promise.all([first, second, forced]);
    expect(feed.loading()).toBe(false);
  });

  it("soon after a good refresh does nothing unless forced", async () => {
    const { feed, calls, time, seen } = rig();
    const first = feed.refresh();
    last(calls).resolve({ entries: LIST });
    await first;
    const changes = seen.changes;

    time.at = T0 + REFRESH_MIN_MS - 1;
    await feed.refresh();
    expect(calls).toHaveLength(1);
    expect(seen.changes).toBe(changes);
    expect(feed.loading()).toBe(false);

    const forced = feed.refresh(true);
    expect(calls).toHaveLength(2);
    last(calls).resolve({ entries: [LIST[0]] });
    await forced;
    expect(feed.entries()).toEqual([LIST[0] as SessionEntry]);
    expect(feed.loadedAt()).toBe(T0 + REFRESH_MIN_MS - 1);
  });

  it("refreshes again once the minimum has passed", async () => {
    const { feed, calls, time } = rig();
    const first = feed.refresh();
    last(calls).resolve({ entries: LIST });
    await first;
    time.at = T0 + REFRESH_MIN_MS;
    const second = feed.refresh();
    expect(calls).toHaveLength(2);
    last(calls).resolve({ entries: [] });
    await second;
    expect(feed.entries()).toEqual([]);
  });

  it("a failed request keeps the old list and says why", async () => {
    const { feed, calls, time, seen } = rig();
    const first = feed.refresh();
    last(calls).resolve({ entries: LIST });
    await first;
    time.at = T0 + 60_000;
    const second = feed.refresh();
    last(calls).reject(new Error("bridge request timed out: list_sessions\n  at somewhere"));
    await second;
    expect(feed.entries()).toEqual(LIST);
    expect(feed.error()).toBe("bridge request timed out: list_sessions");
    expect(feed.loadedAt()).toBe(T0);
    expect(feed.loading()).toBe(false);
    expect(seen.changes).toBe(4);
  });

  it("a failure does not start the quiet time: the next call asks again", async () => {
    const { feed, calls } = rig();
    const first = feed.refresh();
    last(calls).reject("no bridge (offline)");
    await first;
    expect(feed.error()).toBe("no bridge (offline)");
    expect(feed.loadedAt()).toBeUndefined();
    const second = feed.refresh();
    expect(calls).toHaveLength(2);
    last(calls).resolve({ entries: LIST });
    await second;
    expect(feed.error()).toBe("");
    expect(feed.entries()).toEqual(LIST);
  });

  it("a parser that throws is a failure, not a crash", async () => {
    const { feed, calls } = rig({
      parse: () => {
        throw new Error("bad reply");
      },
    });
    const done = feed.refresh();
    last(calls).resolve({});
    await done;
    expect(feed.error()).toBe("bad reply");
    expect(feed.entries()).toEqual([]);
    expect(feed.loadedAt()).toBeUndefined();
    expect(feed.loading()).toBe(false);
  });

  it("a request port that throws at once is a failure, and the feed is not stuck", async () => {
    let attempts = 0;
    const seen = { changes: 0 };
    const feed = new SessionsFeed({
      request: () => {
        attempts += 1;
        if (attempts === 1) throw new Error("port closed");
        return Promise.resolve({ entries: LIST });
      },
      parse: (reply) => (reply as { entries: SessionEntry[] }).entries,
      now: () => T0,
      onChange: () => (seen.changes += 1),
    });
    await feed.refresh();
    expect(feed.error()).toBe("port closed");
    expect(feed.loading()).toBe(false);
    expect(seen.changes).toBe(2);
    await feed.refresh();
    expect(attempts).toBe(2);
    expect(feed.entries()).toEqual(LIST);
    expect(feed.error()).toBe("");
  });

  it("an onChange that throws breaks neither refresh nor rename", async () => {
    const feed = new SessionsFeed({
      request: () => Promise.resolve({ entries: LIST }),
      parse: (reply) => (reply as { entries: SessionEntry[] }).entries,
      now: () => T0,
      onChange: () => {
        throw new Error("repaint failed");
      },
    });
    await feed.refresh(true);
    expect(feed.entries()).toEqual(LIST);
    expect(feed.loading()).toBe(false);
    expect(await feed.rename("a", "renamed")).toBe(true);
  });
});

describe("rename", () => {
  async function loaded() {
    const made = rig();
    const done = made.feed.refresh();
    last(made.calls).resolve({ entries: LIST });
    await done;
    return made;
  }

  it("asks the bridge, then renames the entry in the list", async () => {
    const { feed, calls, seen } = await loaded();
    const before = feed.entries();
    const changes = seen.changes;
    const done = feed.rename("b", "beta two");
    expect(last(calls).method).toBe("session.rename");
    expect(last(calls).params).toEqual({ session_id: "b", name: "beta two" });
    expect(last(calls).timeoutMs).toBe(LIST_TIMEOUT_MS);
    expect(feed.entries()).toBe(before);
    last(calls).resolve({ ok: true });
    expect(await done).toBe(true);
    expect(feed.entries().map((one) => one.title)).toEqual(["alpha", "beta two"]);
    expect(feed.entries()).not.toBe(before);
    expect(feed.entries()[0]).toBe(before[0] as SessionEntry);
    expect(before[1]?.title).toBe("beta");
    expect(feed.error()).toBe("");
    expect(seen.changes).toBe(changes + 1);
  });

  it("a failed rename changes no entry and says why", async () => {
    const { feed, calls, seen } = await loaded();
    const changes = seen.changes;
    const done = feed.rename("b", "beta two");
    last(calls).reject(new Error("session.rename: remote-only row\nhint"));
    expect(await done).toBe(false);
    expect(feed.entries()).toEqual(LIST);
    expect(feed.error()).toBe("session.rename: remote-only row");
    expect(seen.changes).toBe(changes + 1);
  });

  it("a good rename clears an old error", async () => {
    const { feed, calls } = await loaded();
    const failed = feed.rename("a", "x");
    last(calls).reject(new Error("nope"));
    await failed;
    const ok = feed.rename("a", "alpha prime");
    last(calls).resolve(null);
    expect(await ok).toBe(true);
    expect(feed.error()).toBe("");
  });

  it("an id that is not listed changes no entry", async () => {
    const { feed, calls } = await loaded();
    const done = feed.rename("zzz", "ghost");
    last(calls).resolve({});
    expect(await done).toBe(true);
    expect(feed.entries()).toEqual(LIST);
  });

  it("a request port that throws at once resolves false", async () => {
    const feed = new SessionsFeed({
      request: () => {
        throw new Error("port closed");
      },
      parse: () => [],
    });
    expect(await feed.rename("a", "x")).toBe(false);
    expect(feed.error()).toBe("port closed");
  });
});
