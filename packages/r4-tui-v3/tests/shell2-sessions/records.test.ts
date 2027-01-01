/** `list_sessions` reply → SessionEntry rows (task s5-01). */

import { describe, expect, it } from "bun:test";
import { parseEntry, parseSessionList, parseTime } from "../../src/shell2/sessions/records";
import { UNNAMED } from "../../src/shell2/sessions/types";

/** A row as the bridge sends it (src/bridge/rpc-types.gen.ts, SessionListRow). */
function wire(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "s-1",
    name: "fit residuals",
    created_at: "2026-11-20T10:00:00+00:00",
    updated_at: "2026-11-24T00:00:00+00:00",
    model: "fixture-model",
    message_count: 12,
    project_id: "example",
    archived_at: "",
    pinned: false,
    venue: "local",
    state: "completed",
    turn_count: 5,
    sync: "local-only",
    session_kind: "",
    ...over,
  };
}

describe("parseTime", () => {
  it("reads an ISO time with a zone", () => {
    expect(parseTime("2026-11-24T00:00:00Z")).toBe(Date.UTC(2026, 10, 24));
    expect(parseTime("2026-11-24T09:00:00+09:00")).toBe(Date.UTC(2026, 10, 24));
    expect(parseTime("2026-11-23T19:00:00.500-0500")).toBe(Date.UTC(2026, 10, 24) + 500);
  });

  it("reads a time with no zone as UTC", () => {
    expect(parseTime("2026-11-24T00:00:00")).toBe(Date.UTC(2026, 10, 24));
    expect(parseTime("2026-11-24T01:02:03.250")).toBe(Date.UTC(2026, 10, 24, 1, 2, 3, 250));
    expect(parseTime("  2026-11-24T00:00:00  ")).toBe(Date.UTC(2026, 10, 24));
  });

  it("reads a number as seconds or milliseconds", () => {
    expect(parseTime(1_761_300_000)).toBe(1_761_300_000_000);
    expect(parseTime(1_761_300_000_123)).toBe(1_761_300_000_123);
    expect(parseTime(1.5)).toBe(1500);
  });

  it("answers undefined for what is not a time", () => {
    for (const value of ["", "   ", "yesterday", 0, -5, Number.NaN, Number.POSITIVE_INFINITY, null, undefined, {}, [], true]) {
      expect(parseTime(value)).toBeUndefined();
    }
  });
});

describe("parseEntry", () => {
  it("maps a full row", () => {
    expect(parseEntry(wire())).toEqual({
      id: "s-1",
      title: "fit residuals",
      project: "example",
      model: "fixture-model",
      venue: "local",
      state: "completed",
      updatedAt: Date.UTC(2026, 10, 24),
      turns: 5,
      pinned: false,
      archived: false,
      // 2026-12-24 (IC-19): the sync word and the day it was made are read.
      sync: "local-only",
      createdAt: Date.UTC(2026, 10, 20, 10),
    });
  });

  it("refuses what is not a row, a row with no id, and a child session", () => {
    for (const raw of [null, undefined, "s-1", 7, [], [wire()]]) expect(parseEntry(raw)).toBeNull();
    expect(parseEntry(wire({ id: "" }))).toBeNull();
    expect(parseEntry(wire({ id: "   " }))).toBeNull();
    expect(parseEntry(wire({ id: 42 }))).toBeNull();
    expect(parseEntry(wire({ session_kind: "subagent" }))).toBeNull();
  });

  it("trims the id", () => {
    expect(parseEntry(wire({ id: " s-9 " }))?.id).toBe("s-9");
  });

  it("names a session without a name", () => {
    expect(parseEntry(wire({ name: "" }))?.title).toBe(UNNAMED);
    expect(parseEntry(wire({ name: "   " }))?.title).toBe(UNNAMED);
    expect(parseEntry(wire({ name: null }))?.title).toBe(UNNAMED);
    const { name: _name, ...rest } = wire();
    expect(parseEntry(rest)?.title).toBe(UNNAMED);
  });

  it("makes the name one display-safe line", () => {
    expect(parseEntry(wire({ name: "  fit\n residuals\t now " }))?.title).toBe("fit residuals now");
    const title = parseEntry(wire({ name: "evil\x1b]0;pwned\x07 name" }))?.title ?? "";
    expect(title).not.toContain("\x1b");
    expect(title).not.toContain("\x07");
    expect(title).toContain("evil");
    expect(title).toContain("name");
  });

  it("reads the text fields by type", () => {
    const made = parseEntry(wire({ project_id: null, model: null, venue: 3, state: undefined }));
    expect(made).toMatchObject({ project: "", model: "", venue: "", state: "" });
    expect(parseEntry(wire({ venue: "cluster:alpha" }))?.venue).toBe("cluster:alpha");
  });

  it("lower-cases and trims the state, and keeps an unknown word", () => {
    expect(parseEntry(wire({ state: " Ongoing " }))?.state).toBe("ongoing");
    expect(parseEntry(wire({ state: "PAUSED" }))?.state).toBe("paused");
  });

  it("takes the time from updated_at, then created_at", () => {
    expect(parseEntry(wire({ updated_at: "2026-11-24T00:00:00" }))?.updatedAt).toBe(Date.UTC(2026, 10, 24));
    expect(parseEntry(wire({ updated_at: "" }))?.updatedAt).toBe(Date.UTC(2026, 10, 20, 10));
    expect(parseEntry(wire({ updated_at: "garbage", created_at: "2026-11-21T00:00:00Z" }))?.updatedAt).toBe(Date.UTC(2026, 10, 21));
    expect(parseEntry(wire({ updated_at: null, created_at: null }))?.updatedAt).toBeUndefined();
  });

  it("counts turns as a whole number, 0 when there is no count", () => {
    expect(parseEntry(wire({ turn_count: 7.9 }))?.turns).toBe(7);
    for (const count of [null, undefined, "5", -1, 0, Number.NaN]) expect(parseEntry(wire({ turn_count: count }))?.turns).toBe(0);
  });

  it("is pinned only on true, archived on a non-blank archived_at", () => {
    expect(parseEntry(wire({ pinned: true }))?.pinned).toBe(true);
    for (const pinned of ["true", 1, null]) expect(parseEntry(wire({ pinned }))?.pinned).toBe(false);
    expect(parseEntry(wire({ archived_at: "2026-11-22T00:00:00+00:00" }))?.archived).toBe(true);
    for (const archived of ["", "  ", null, undefined]) expect(parseEntry(wire({ archived_at: archived }))?.archived).toBe(false);
  });
});

describe("parseSessionList", () => {
  it("keeps the reply's order and drops unusable rows", () => {
    const reply = { sessions: [wire({ id: "b" }), null, wire({ id: "" }), wire({ id: "a" }), "junk", wire({ id: "kid", session_kind: "subagent" })], remote_available: false };
    expect(parseSessionList(reply).map((entry) => entry.id)).toEqual(["b", "a"]);
  });

  it("keeps the first of two rows with one id", () => {
    const reply = { sessions: [wire({ id: "a", name: "first" }), wire({ id: "a", name: "second" }), wire({ id: " a ", name: "third" })] };
    expect(parseSessionList(reply)).toHaveLength(1);
    expect(parseSessionList(reply)[0]?.title).toBe("first");
  });

  it("answers [] for a reply that has no list", () => {
    for (const reply of [null, undefined, "x", 3, [], {}, { sessions: null }, { sessions: "many" }, { sessions: { a: wire() } }]) {
      expect(parseSessionList(reply)).toEqual([]);
    }
  });

  it("reads the fixture bridge's rows (tests/pty-live/fixture-bridge/server.ts)", () => {
    const rows = [0, 1, 2].map((i) => ({
      id: `fxsess0${i}-0000-0000-0000-000000000000`,
      name: `fixture session ${i}`,
      model: "fixture-model",
      created_at: "2026-10-21T10:00:00",
      updated_at: `2026-10-21T1${i}:0${i}:00`,
      venue: i % 2 ? "frontend" : "local",
      state: i % 3 ? "completed" : "ongoing",
      sync: i % 2 ? "mirrored" : "local-only",
    }));
    const entries = parseSessionList({ sessions: rows, remote_available: false, remote_reason: "", sync_mode: "" });
    expect(entries.map((entry) => entry.state)).toEqual(["ongoing", "completed", "completed"]);
    expect(entries[1]).toMatchObject({ venue: "frontend", project: "", turns: 0, updatedAt: Date.UTC(2026, 9, 21, 11, 1) });
  });
});
