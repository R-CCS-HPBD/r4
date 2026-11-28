/** lib/sidebar.ts (task ux-w2-04): followed sessions + the server's list. */

import { describe, expect, test } from "vitest";

import { sidebarGroups, sidebarRows, summaryRow } from "../../src/lib/sidebar";
import type { SessionSummary } from "../../src/types";
import { sessionRows } from "../../src/ui";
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
    expect(quiet.title).toBe("new session");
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
