import { beforeAll, describe, expect, test } from "vitest";

import { attentionLabel, emptyViewState, lastActivity, sessionView, viewAttention } from "../../src/core";
import { flatRows, sessionGroups, sessionKey, sessionRows } from "../../src/model/sessions";
import type { KeyPress, SessionRow } from "../../src/types";
import { Ops, T0, fold } from "../ops";

const k = (key: string, mods: Partial<KeyPress> = {}): KeyPress => ({ key, ...mods });

/** a: needs you (an open Ask); b: a running turn; c, d: idle (d newer);
 * e: no title; f: idle, but its state says needs_you; g: a running Task. */
function world() {
  return fold(
    new Ops("a", { title: "fit residuals" }).turn(10, "t1").ask(20, "q1", "write results/fit.md?"),
    new Ops("b", { title: "night compare", project: "other" }).turn(30, "t1"),
    new Ops("c", { title: "yield eval" }).turn(5, "t1").endTurn(6, "t1"),
    new Ops("d", { title: "plot" }).turn(40, "t1").endTurn(41, "t1"),
    new Ops("e", { title: "  " }),
    new Ops("f", { title: "stuck", state: "needs_you" }),
    new Ops("g", { title: "tune", state: "idle" }).task(50, { id: "loop1", kind: "loop", title: "tune-lr", state: "running", startedAt: T0 + 50 }),
  );
}

describe("sessionRows", () => {
  test("one row per session in state order, counts from the core", () => {
    const state = world();
    const rows = sessionRows(state, { currentSid: "b" });
    expect(rows.map((r) => r.sid)).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
    for (const row of rows) {
      const view = sessionView(state, row.sid);
      if (!view) throw new Error("missing view");
      const counts = viewAttention(view);
      expect(row.running).toBe(counts.running);
      expect(row.needsYou).toBe(counts.needsYou);
      expect(row.counts).toBe(attentionLabel(counts, ""));
      expect(row.lastAt).toBe(lastActivity(view));
      expect(row.current).toBe(row.sid === "b");
    }
  });

  test("titles, projects and the pending question", () => {
    const rows = sessionRows(world());
    const bySid = Object.fromEntries(rows.map((r) => [r.sid, r]));
    expect(bySid.a?.title).toBe("fit residuals");
    expect(bySid.a?.question).toBe("write results/fit.md?");
    expect(bySid.a?.counts).toBe("1 running · 1 needs you");
    expect(bySid.b?.project).toBe("other");
    expect(bySid.e?.title).toBe("New conversation");
    expect(bySid.c && "question" in bySid.c).toBe(false);
    expect(bySid.c?.counts).toBe("");
  });

  test("groups by counts and by the session's own state", () => {
    const groups = Object.fromEntries(sessionRows(world()).map((r) => [r.sid, r.group]));
    expect(groups).toEqual({ a: "needs", b: "working", c: "recent", d: "recent", e: "recent", f: "needs", g: "working" });
  });

  test("an answered Ask no longer counts", () => {
    const state = fold(new Ops("a").ask(1, "q1", "go?").resolve(2, "q1"));
    const [row] = sessionRows(state);
    expect(row?.group).toBe("recent");
    expect(row && "question" in row).toBe(false);
  });

  test("an empty state has no rows", () => {
    expect(sessionRows(emptyViewState())).toEqual([]);
    expect(sessionGroups(emptyViewState())).toEqual([]);
  });
});

describe("sessionGroups", () => {
  test("needs, working, recent; newest first inside a group", () => {
    const groups = sessionGroups(world());
    expect(groups.map((g) => [g.id, g.title])).toEqual([
      ["needs", "Needs you"],
      ["working", "Working"],
      ["recent", "Recent"],
    ]);
    expect(groups[0]?.rows.map((r) => r.sid)).toEqual(["a", "f"]);
    expect(groups[1]?.rows.map((r) => r.sid)).toEqual(["g", "b"]);
    expect(groups[2]?.rows.map((r) => r.sid)).toEqual(["d", "c", "e"]);
  });

  test("ties in time order by sid", () => {
    const state = fold(new Ops("z"), new Ops("m"), new Ops("q"));
    expect(sessionGroups(state)[0]?.rows.map((r) => r.sid)).toEqual(["m", "q", "z"]);
  });

  test("the filter matches title, project or question, any case; empty groups go", () => {
    const state = world();
    expect(flatRows(sessionGroups(state, { filter: "  FIT " })).map((r) => r.sid)).toEqual(["a"]);
    expect(flatRows(sessionGroups(state, { filter: "other" })).map((r) => r.sid)).toEqual(["b"]);
    expect(flatRows(sessionGroups(state, { filter: "results/" })).map((r) => r.sid)).toEqual(["a"]);
    expect(sessionGroups(state, { filter: "other" }).map((g) => g.id)).toEqual(["working"]);
    expect(sessionGroups(state, { filter: "nothing like this" })).toEqual([]);
    expect(flatRows(sessionGroups(state, { filter: "   " }))).toHaveLength(7);
  });
});

describe("sessionKey", () => {
  let rows: SessionRow[] = [];
  beforeAll(() => {
    rows = flatRows(sessionGroups(world()));
  });

  test("arrows move and stop at the ends; -1 enters at 0", () => {
    expect(sessionKey(-1, rows, k("ArrowDown"))).toEqual({ cursor: 0, used: true });
    expect(sessionKey(-1, rows, k("ArrowUp"))).toEqual({ cursor: 0, used: true });
    expect(sessionKey(2, rows, k("ArrowDown"))).toEqual({ cursor: 3, used: true });
    expect(sessionKey(rows.length - 1, rows, k("ArrowDown")).cursor).toBe(rows.length - 1);
    expect(sessionKey(0, rows, k("ArrowUp")).cursor).toBe(0);
  });

  test("Home, End and a cursor past the end", () => {
    expect(sessionKey(4, rows, k("Home")).cursor).toBe(0);
    expect(sessionKey(0, rows, k("End")).cursor).toBe(rows.length - 1);
    expect(sessionKey(99, rows, k("ArrowUp")).cursor).toBe(rows.length - 2);
  });

  test("Enter opens the row at the cursor", () => {
    expect(sessionKey(0, rows, k("Enter"))).toEqual({ cursor: 0, used: true, open: rows[0]?.sid });
    expect(sessionKey(-1, rows, k("Enter"))).toEqual({ cursor: -1, used: true });
  });

  test("no rows", () => {
    const none: SessionRow[] = [];
    for (const key of ["ArrowUp", "ArrowDown", "Home", "End", "Enter"]) {
      expect(sessionKey(3, none, k(key))).toEqual({ cursor: -1, used: true });
    }
  });

  test("chords and other keys are not used", () => {
    expect(sessionKey(1, rows, k("ArrowDown", { ctrl: true }))).toEqual({ cursor: 1, used: false });
    expect(sessionKey(1, rows, k("x"))).toEqual({ cursor: 1, used: false });
  });
});
