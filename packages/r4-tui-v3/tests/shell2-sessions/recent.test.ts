/** "Recent in <project>" on the idle screen (task s5-06, plan mockup 80-A). */

import { describe, expect, it } from "bun:test";
import { renderText } from "../../../r4-console-core/src/render/index";
import { recentSessions } from "../../src/shell2/sessions/recent";
import { IDLE_RECENT_CAP } from "../../src/shell2/sessions/types";
import { DAY, HOUR, Log, T0, entry } from "./helpers";

const HERE = { currentId: "here", project: "example" };

describe("recentSessions", () => {
  it("maps an entry to the core's row", () => {
    const made = recentSessions([entry("a", { title: "fit residuals", state: "completed", turns: 5, updatedAt: T0 - 2 * HOUR })], HERE);
    expect(made).toEqual([{ title: "fit residuals", state: "done", detail: "5 turns", at: T0 - 2 * HOUR }]);
  });

  it("glyph and words follow the state", () => {
    const made = recentSessions(
      [
        entry("bad", { state: "error", turns: 1, updatedAt: T0 - 1 }),
        entry("halt", { state: "stopped", turns: 0, updatedAt: T0 - 2 }),
        entry("open", { state: "ongoing", turns: 2, updatedAt: T0 - 3 }),
      ],
      HERE,
    );
    expect(made.map((one) => [one.state, one.detail])).toEqual([
      ["failed", "failed · 1 turn"],
      ["stopped", "stopped"],
      ["waiting", "2 turns"],
    ]);
  });

  it("an entry without a time has no `at` key", () => {
    const made = recentSessions([entry("a", { updatedAt: undefined })], HERE);
    expect(made).toHaveLength(1);
    expect(Object.hasOwn(made[0] as object, "at")).toBe(false);
  });

  it("leaves out the session on screen and archived sessions", () => {
    const made = recentSessions([entry("here"), entry("gone", { archived: true }), entry("kept", { title: "kept" })], HERE);
    expect(made.map((one) => one.title)).toEqual(["kept"]);
  });

  it("shows the project on screen; an entry that names no project stays", () => {
    const entries = [entry("a", { title: "mine", project: "example" }), entry("b", { title: "other", project: "mouse" }), entry("c", { title: "nameless", project: "" })];
    expect(recentSessions(entries, HERE).map((one) => one.title)).toEqual(["mine", "nameless"]);
    expect(recentSessions(entries, { currentId: "", project: "" }).map((one) => one.title)).toEqual(["mine", "other", "nameless"]);
  });

  it("newest first; no time last; ties keep the list's order", () => {
    const entries = [
      entry("none-1", { title: "none-1", updatedAt: undefined }),
      entry("old", { title: "old", updatedAt: T0 - 4 * DAY }),
      entry("tie-1", { title: "tie-1", updatedAt: T0 - DAY }),
      entry("new", { title: "new", updatedAt: T0 }),
      entry("tie-2", { title: "tie-2", updatedAt: T0 - DAY }),
      entry("none-2", { title: "none-2", updatedAt: undefined }),
    ];
    expect(recentSessions(entries, { ...HERE, cap: 10 }).map((one) => one.title)).toEqual(["new", "tie-1", "tie-2", "old", "none-1", "none-2"]);
  });

  it("is capped after the sort", () => {
    const entries = Array.from({ length: 9 }, (_, index) => entry(`s${index}`, { title: `s${index}`, updatedAt: T0 - (9 - index) * HOUR }));
    expect(recentSessions(entries, HERE).map((one) => one.title)).toEqual(["s8", "s7", "s6", "s5", "s4"]);
    expect(recentSessions(entries, HERE)).toHaveLength(IDLE_RECENT_CAP);
    expect(recentSessions(entries, { ...HERE, cap: 2 }).map((one) => one.title)).toEqual(["s8", "s7"]);
    expect(recentSessions(entries, { ...HERE, cap: 0 })).toEqual([]);
    expect(recentSessions(entries, { ...HERE, cap: -1 })).toEqual([]);
  });

  it("does not change its input", () => {
    const entries = Object.freeze([Object.freeze(entry("a", { updatedAt: T0 - DAY })), Object.freeze(entry("b", { updatedAt: T0 }))]);
    expect(recentSessions(entries, HERE).map((one) => one.title)).toEqual(["title b", "title a"]);
    expect(entries.map((one) => one.id)).toEqual(["a", "b"]);
    expect(recentSessions([], HERE)).toEqual([]);
  });

  it("is what the core's idle screen draws (mockup 80-A)", () => {
    const entries = [
      entry("a", { title: "fit residuals", state: "completed", turns: 5, updatedAt: T0 - 2 * HOUR }),
      entry("b", { title: "yield eval", state: "error", turns: 1, updatedAt: T0 - 4 * DAY }),
    ];
    const view = new Log("here", { title: "" }).view();
    const text = renderText(view, 80, { now: T0, height: 24, recent: recentSessions(entries, HERE) });
    const lines = text.split("\n");
    const at = lines.findIndex((line) => line.trim() === "Recent in example");
    expect(at).toBeGreaterThan(0);
    expect(lines[at + 1]).toMatch(/^\s+✓ fit residuals\s+5 turns\s+2h ago$/u);
    expect(lines[at + 2]).toMatch(/^\s+✗ yield eval\s+failed · 1 turn\s+4d ago$/u);
  });
});
