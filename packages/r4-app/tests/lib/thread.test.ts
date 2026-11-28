/** lib/thread.ts (task ux-w2-05): what one Thread shows. */

import { describe, expect, test } from "vitest";

import { askFor, columnsFor, crumbs, threadParts } from "../../src/lib/thread";
import { CHAR_PX, LIMITED_NOTICE, MAX_COLUMNS, MIN_COLUMNS, STALE_NOTICE } from "../../src/types";
import { type SessionView, renderLines, sessionView } from "../../src/ui";
import { Ops, T0, fold } from "../helpers";

function viewOf(ops: Ops): SessionView {
  const view = sessionView(fold(ops), ops.sid);
  if (view === undefined) throw new Error("no view");
  return view;
}

const task = (id: string, title: string, parentId?: string) => ({
  id,
  kind: "agent",
  title,
  state: "running",
  steerable: false,
  ...(parentId ? { parentId } : {}),
});

/** A session with a finished turn, a running turn, a Task tree
 * root → mid → leaf, and Asks: one of the session, one of `leaf`. */
function rich(): Ops {
  return new Ops("s1", { title: "Notes" })
    .turn(10, "t1", "first question")
    .op(11, "block.add", { block: { id: "b1", turnId: "t1", kind: "text", state: "ok", startedAt: T0 + 11, summary: "An answer." } })
    .endTurn(20, "t1")
    .task(30, task("root", "team"))
    .task(31, task("mid", "reviewer", "root"))
    .task(32, task("leaf", "checker", "mid"))
    .turn(40, "t2", "second question")
    .ask(50, "a-leaf", "Leaf wants to run?", { taskId: "leaf" })
    .ask(60, "a-main", "Main wants to run?");
}

describe("thread", () => {
  test.each([
    [0, MIN_COLUMNS],
    [-5, MIN_COLUMNS],
    [Number.NaN, MIN_COLUMNS],
    [Number.POSITIVE_INFINITY, MIN_COLUMNS],
    [100 * CHAR_PX, 100],
    [100 * CHAR_PX + CHAR_PX - 0.01, 100],
    [10 * CHAR_PX, MIN_COLUMNS],
    [1000 * CHAR_PX, MAX_COLUMNS],
  ])("columnsFor(%f) is %i", (px, columns) => {
    expect(columnsFor(px)).toBe(columns);
  });

  test("columnsFor with another character width", () => {
    expect(columnsFor(800, 10)).toBe(80);
  });

  test("askFor: the session's Thread takes the oldest open Ask, whoever's", () => {
    expect(askFor(viewOf(rich()))?.id).toBe("a-leaf");
  });

  test("askFor: a Task's Thread takes only that Task's Ask", () => {
    const view = viewOf(rich());
    expect(askFor(view, "leaf")?.id).toBe("a-leaf");
    expect(askFor(view, "mid")).toBeUndefined();
  });

  test("askFor: answered Asks are not shown", () => {
    const view = viewOf(rich().resolve(70, "a-leaf"));
    expect(askFor(view)?.id).toBe("a-main");
    expect(askFor(view, "leaf")).toBeUndefined();
    expect(askFor(viewOf(new Ops("s2")))).toBeUndefined();
  });

  test("crumbs: none for the session", () => {
    expect(crumbs(viewOf(rich()), "s1")).toEqual([]);
  });

  test("crumbs: session, ancestors root first, the Task", () => {
    expect(crumbs(viewOf(rich()), "s1", "leaf")).toEqual([
      { label: "Notes", route: { page: "session", sid: "s1" } },
      { label: "team", route: { page: "task", sid: "s1", taskId: "root" } },
      { label: "reviewer", route: { page: "task", sid: "s1", taskId: "mid" } },
      { label: "checker", route: { page: "task", sid: "s1", taskId: "leaf" } },
    ]);
  });

  test("crumbs: an untitled session and an unknown Task", () => {
    expect(crumbs(viewOf(new Ops("s2", { title: " " })), "s2", "ghost")).toEqual([
      { label: "new session", route: { page: "session", sid: "s2" } },
      { label: "ghost", route: { page: "task", sid: "s2", taskId: "ghost" } },
    ]);
  });

  test("crumbs: the walk stops at a missing parent and at a cycle", () => {
    const orphan = new Ops("s3", { title: "T" }).task(1, task("x", "child", "gone"));
    expect(crumbs(viewOf(orphan), "s3", "x").map((c) => c.label)).toEqual(["T", "child"]);
    const cycle = new Ops("s4", { title: "T" }).task(1, task("p", "P", "q")).task(2, task("q", "Q", "p"));
    const labels = crumbs(viewOf(cycle), "s4", "p").map((c) => c.label);
    expect(labels[0]).toBe("T");
    expect(labels[labels.length - 1]).toBe("P");
    expect(new Set(labels).size).toBe(labels.length);
  });

  test("threadParts: loading", () => {
    expect(threadParts(undefined, "s1", { width: 80, now: T0 })).toEqual({
      loading: true,
      thread: [],
      live: [],
      running: false,
      limited: false,
      crumbs: [],
    });
  });

  test("threadParts: rows are the core's thread and live rows", () => {
    const view = viewOf(rich());
    const parts = threadParts(view, "s1", { width: 100, now: T0 + 100 });
    const rows = renderLines(view, 100, { now: T0 + 100 });
    expect(parts.loading).toBe(false);
    expect(parts.thread).toEqual(rows.filter((r) => r.region === "thread"));
    expect(parts.live).toEqual(rows.filter((r) => r.region === "live"));
    expect(parts.thread.length).toBeGreaterThan(0);
    expect(parts.live.length).toBeGreaterThan(0);
    expect(parts.running).toBe(true);
    expect(parts.limited).toBe(false);
    expect("notice" in parts).toBe(false);
    expect(parts.ask?.id).toBe("a-leaf");
    expect(parts.crumbs).toEqual([]);
  });

  test("threadParts: the UI options reach the renderer", () => {
    const view = viewOf(rich());
    const options = { width: 90, now: T0 + 100, expand: { b1: 2 }, focus: "b1", tzOffsetMin: 540 };
    const rows = renderLines(view, 90, { now: T0 + 100, expand: { b1: 2 }, focus: "b1", tzOffsetMin: 540 });
    expect(threadParts(view, "s1", options).thread).toEqual(rows.filter((r) => r.region === "thread"));
  });

  test("threadParts: a Task's Thread", () => {
    const view = viewOf(rich());
    const parts = threadParts(view, "s1", { width: 80, now: T0 + 100, taskId: "leaf" });
    const rows = renderLines(view, 80, { now: T0 + 100, taskId: "leaf" });
    expect(parts.thread).toEqual(rows.filter((r) => r.region === "thread"));
    expect(parts.running).toBe(false);
    expect(parts.ask?.id).toBe("a-leaf");
    expect(parts.crumbs.map((c) => c.label)).toEqual(["Notes", "team", "reviewer", "checker"]);
  });

  test("threadParts: idle", () => {
    const view = viewOf(new Ops("s2", { title: "Quiet" }).turn(1, "t1").endTurn(2, "t1"));
    const parts = threadParts(view, "s2", { width: 80, now: T0 + 10 });
    expect(parts.running).toBe(false);
    expect(parts.live).toEqual([]);
    expect("ask" in parts).toBe(false);
  });

  test("threadParts: limited detail says so", () => {
    const parts = threadParts(viewOf(new Ops("s5", { detail: "limited" })), "s5", { width: 80, now: T0 });
    expect(parts.limited).toBe(true);
    expect(parts.notice).toBe(LIMITED_NOTICE);
  });

  test("threadParts: a gap says the copy is being refreshed (before limited)", () => {
    const ops = new Ops("s6", { detail: "limited" }).turn(1, "t1").skip(2).turn(5, "t2");
    const view = viewOf(ops);
    expect(view.stale).toBe(true);
    expect(view.lastSeq).toBeGreaterThan(0);
    expect(threadParts(view, "s6", { width: 80, now: T0 }).notice).toBe(STALE_NOTICE);
  });
});
