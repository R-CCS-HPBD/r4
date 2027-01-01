/** lib/sidebar.ts (task ux-w2-04): followed sessions + the server's list. */

import { describe, expect, test } from "vitest";

import { BACKGROUND_FOLLOW_LIMIT, archivedRows, followCandidates, sidebarGroups, sidebarRows, summaryRow } from "../../src/lib/sidebar";
import type { SessionSummary } from "../../src/types";
import { expectSnapshot, sessionRows } from "../../src/ui";
import { Ops, T0, fold } from "../helpers";

function summary(sid: string, fields: Partial<SessionSummary> = {}): SessionSummary {
  return { sid, title: `listed ${sid}`, state: "stopped", venue: "front", updatedAt: T0 - 60_000, ...fields };
}

/** s-ask: an open Ask; s-run: a running Task; s-idle: neither. */
function view() {
  const ask = new Ops("s-ask", { title: "Asks you" }).turn(10, "t1").ask(20, "a1", "Run the tests?");
  const run = new Ops("s-run", { title: "Works" }).task(30, {
    id: "k1",
    kind: "agent",
    title: "explorer",
    state: "running",
    steerable: false,
    startedAt: T0 + 30,
  });
  const idle = new Ops("s-idle", { title: "Quiet" }).turn(5, "t1").endTurn(6, "t1");
  return fold(ask, run, idle);
}

describe("sidebar", () => {
  test("summaryRow", () => {
    expect(summaryRow(summary("x", { state: "ongoing", title: "Live one", updatedAt: 5 }), "x")).toEqual({
      sid: "x",
      title: "Live one",
      project: "",
      group: "working",
      running: 0,
      needsYou: 0,
      counts: "",
      lastAt: 5,
      current: true,
    });
    const quiet = summaryRow(summary("y", { title: "  " }));
    expect(quiet.title).toBe("New conversation");
    expect(quiet.group).toBe("recent");
    expect(quiet.current).toBe(false);
    expect("question" in quiet).toBe(false);
  });

  test("followed rows come from console-ui, unchanged", () => {
    const state = view();
    const rows = sidebarRows(sidebarGroups(state, [], { currentSid: "s-run" }));
    const expected = sessionRows(state, { currentSid: "s-run" });
    for (const row of expected) {
      expect(rows.find((r) => r.sid === row.sid)).toEqual(row);
    }
    expect(rows).toHaveLength(3);
  });

  test("a session known only by id is no row of its own: its listed row, or none (web-next-rubric-04)", () => {
    // What opening /s/does-not-exist and /s/s-slow leaves in the view before any snapshot.
    const state = expectSnapshot(expectSnapshot(view(), "does-not-exist"), "s-slow");
    const groups = sidebarGroups(state, [summary("s-slow", { title: "Slow one" })], { currentSid: "does-not-exist" });
    const rows = sidebarRows(groups);
    expect(rows.map((row) => row.sid).sort()).toEqual(["s-ask", "s-idle", "s-run", "s-slow"]);
    expect(rows.find((row) => row.sid === "s-slow")?.title).toBe("Slow one");
    expect(rows.some((row) => row.title === "New conversation")).toBe(false);
    expect(sidebarRows(sidebarGroups(expectSnapshot(view(), "s-slow"), [summary("s-slow")], { currentSid: "s-slow" })).find((row) => row.sid === "s-slow")?.current).toBe(true);
  });

  test("groups in order, with the pending question", () => {
    const groups = sidebarGroups(view(), []);
    expect(groups.map((g) => [g.id, g.title, g.rows.map((r) => r.sid)])).toEqual([
      ["needs", "Needs you", ["s-ask"]],
      ["working", "Working", ["s-run"]],
      ["recent", "Recent", ["s-idle"]],
    ]);
    expect(groups[0]?.rows[0]?.question).toBe("Run the tests?");
  });

  test("listed sessions not followed join their group; followed ones are not doubled", () => {
    const groups = sidebarGroups(view(), [
      summary("s-ask", { title: "server title" }),
      summary("s-new", { state: "ongoing", updatedAt: T0 + 1 }),
      summary("s-old", { updatedAt: 1 }),
    ]);
    const ids = groups.map((g) => [g.id, g.rows.map((r) => r.sid)]);
    expect(ids).toEqual([
      ["needs", ["s-ask"]],
      ["working", ["s-run", "s-new"]],
      ["recent", ["s-idle", "s-old"]],
    ]);
    expect(groups[0]?.rows[0]?.title).toBe("Asks you");
  });

  test("archived sessions are left out; a sid listed twice gives one row", () => {
    const rows = sidebarRows(sidebarGroups(view(), [summary("a", { state: "archived" }), summary("b"), summary("b", { title: "again" })]));
    expect(rows.filter((r) => r.sid === "a")).toHaveLength(0);
    expect(rows.filter((r) => r.sid === "b").map((r) => r.title)).toEqual(["listed b"]);
  });

  test("archivedRows: what the list calls archived and what was archived here, once each, newest first (web-next-rubric-15)", () => {
    const listed = [
      summary("a", { state: "archived", title: "Old fit", updatedAt: 10 }),
      summary("b"),
      summary("c", { state: "archived", title: "", updatedAt: 20 }),
      summary("a", { state: "archived", title: "again" }),
    ];
    const here = new Map([["a", "Old fit"], ["d", "Just archived"]]);
    const rows = archivedRows(listed, here, { currentSid: "c" });
    expect(rows.map((r) => [r.sid, r.title, r.current])).toEqual([
      ["c", "New conversation", true],
      ["a", "Old fit", false],
      ["d", "Just archived", false],
    ]);
    expect(archivedRows(listed, here, { filter: "FIT" }).map((r) => r.sid)).toEqual(["a"]);
    expect(archivedRows([summary("b")], new Map())).toEqual([]);
  });

  test("a followed conversation the list calls archived is an archived row, not a row of the groups", () => {
    const listed = [summary("s-idle", { state: "archived" })];
    expect(sidebarRows(sidebarGroups(view(), listed)).map((r) => r.sid)).not.toContain("s-idle");
    expect(archivedRows(listed, new Map()).map((r) => r.sid)).toEqual(["s-idle"]);
  });

  test("followCandidates: the newest ongoing conversations, without the open one and what was archived here (web-next-persona-10)", () => {
    const listed = [
      summary("old", { state: "ongoing", updatedAt: 1 }),
      summary("done", { state: "completed", updatedAt: 99 }),
      summary("b", { state: "ongoing", updatedAt: 30 }),
      summary("a", { state: "ongoing", updatedAt: 40 }),
      summary("gone", { state: "archived", updatedAt: 98 }),
      summary("c", { state: "ongoing", updatedAt: 20 }),
      summary("d", { state: "ongoing", updatedAt: 10 }),
    ];
    expect(BACKGROUND_FOLLOW_LIMIT).toBe(3);
    expect(followCandidates(listed)).toEqual(["a", "b", "c"]);
    expect(followCandidates(listed, { currentSid: "a" })).toEqual(["b", "c", "d"]);
    expect(followCandidates(listed, { skip: new Map([["b", "B"]]) })).toEqual(["a", "c", "d"]);
    expect(followCandidates(listed, { limit: 1 })).toEqual(["a"]);
    expect(followCandidates([summary("x")])).toEqual([]);
  });

  test("inside a group: newest first, then sid", () => {
    const rows = sidebarGroups(fold(), [
      summary("c", { updatedAt: 10 }),
      summary("a", { updatedAt: 20 }),
      summary("b", { updatedAt: 10 }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.rows.map((r) => r.sid)).toEqual(["a", "b", "c"]);
  });

  test("a followed row with no activity takes the listed time", () => {
    const empty = fold(new Ops("s-empty", { title: "Empty" }));
    expect(sessionRows(empty)[0]?.lastAt).toBe(0);
    const row = sidebarRows(sidebarGroups(empty, [summary("s-empty", { updatedAt: 777 })]))[0];
    expect(row?.sid).toBe("s-empty");
    expect(row?.lastAt).toBe(777);
    expect(row?.title).toBe("Empty");
    const busy = sidebarRows(sidebarGroups(view(), [summary("s-run", { updatedAt: 1 })])).find((r) => r.sid === "s-run");
    expect(busy?.lastAt).toBe(T0 + 30);
  });

  test("the current session is marked in both sources", () => {
    const rows = sidebarRows(sidebarGroups(view(), [summary("s-new")], { currentSid: "s-new" }));
    expect(rows.filter((r) => r.current).map((r) => r.sid)).toEqual(["s-new"]);
  });

  test("the filter matches title, project or question, case-insensitively", () => {
    const summaries = [summary("s-new", { title: "Tests for the parser" })];
    const ids = (filter: string) => sidebarRows(sidebarGroups(view(), summaries, { filter })).map((r) => r.sid);
    expect(ids("RUN THE")).toEqual(["s-ask"]);
    expect(ids("parser")).toEqual(["s-new"]);
    expect(ids("demo")).toEqual(["s-ask", "s-run", "s-idle"]);
    expect(ids("   ")).toHaveLength(4);
    expect(ids("nothing like it")).toEqual([]);
  });

  test("no sessions, no groups", () => {
    expect(sidebarGroups(fold(), [])).toEqual([]);
  });

  test("sidebarRows flattens in group order", () => {
    expect(sidebarRows(sidebarGroups(view(), [])).map((r) => r.sid)).toEqual(["s-ask", "s-run", "s-idle"]);
  });
});
