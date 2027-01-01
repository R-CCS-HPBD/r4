/** lib/thread.ts (task ux-w2-05): what one Thread shows. */

import { describe, expect, test } from "vitest";

import { askFor, awaitsSnapshot, columnsFor, crumbs, runLink, threadParts, threadPhase, turnRetry } from "../../src/lib/thread";
import { WELCOME_KEYS } from "../../src/lib/keys";
import { CHAR_PX, LIMITED_NOTICE, MAX_COLUMNS, MIN_COLUMNS, STALE_NOTICE, UNMEASURED_COLUMNS } from "../../src/types";
import { type SessionView, emptyViewState, expectSnapshot, renderLines, sessionView } from "../../src/ui";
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
    [0, UNMEASURED_COLUMNS],
    [-5, UNMEASURED_COLUMNS],
    [Number.NaN, UNMEASURED_COLUMNS],
    [Number.POSITIVE_INFINITY, UNMEASURED_COLUMNS],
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

  test("columnsFor: the measured cell decides, so rows are never wider than their box (web-next-rubric-07)", () => {
    // The review's numbers: a 768 px Thread in a font whose cell is 9.63 px.
    // The old guess (8.4 px) gave 91 columns = 876 px of text in 768 px.
    const cell = 9.63;
    expect(columnsFor(768, cell)).toBe(79);
    expect(columnsFor(768, cell) * cell).toBeLessThanOrEqual(768);
    // A phone gets its true count, below the old floor of 40.
    expect(columnsFor(375, cell)).toBe(38);
    expect(MIN_COLUMNS).toBeLessThanOrEqual(30);
    expect(columnsFor(100, cell)).toBe(MIN_COLUMNS);
    // An unusable cell falls back to CHAR_PX, which is no narrower than a
    // real 16 px monospace cell.
    expect(CHAR_PX).toBeGreaterThanOrEqual(9.6);
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(columnsFor(970, bad)).toBe(columnsFor(970));
    expect(columnsFor(970)).toBe(Math.floor(970 / CHAR_PX));
  });

  test("runLink: a workflow run's Task, and its steps, lead to the run (web-next-rubric-20)", () => {
    const ops = new Ops("s1", { title: "Notes" })
      .task(1, { ...task("workflow:exec-7", "two_step"), kind: "workflow", external: { runId: "exec-7" } })
      .task(2, { ...task("step:exec-7:produce", "produce", "workflow:exec-7"), kind: "step" })
      .task(3, { ...task("wf1", "legacy id"), kind: "workflow", external: { runId: "exec-9" } })
      .task(4, { ...task("teamrun:r1", "plan run"), kind: "teamup", external: { runId: "r1" } })
      .task(5, task("agent:a1", "explorer"));
    const view = viewOf(ops);
    const link = { id: "exec-7", route: { page: "workflow", executionId: "exec-7" } };
    expect(runLink(view, "workflow:exec-7")).toEqual(link);
    expect(runLink(view, "step:exec-7:produce")).toEqual(link);
    expect(runLink(view, "wf1")).toEqual({ id: "exec-9", route: { page: "workflow", executionId: "exec-9" } });
    // A run id alone is no execution: a team-up plan run carries one too.
    expect(runLink(view, "teamrun:r1")).toBeUndefined();
    expect(runLink(view, "agent:a1")).toBeUndefined();
    expect(runLink(view, "nope")).toBeUndefined();
    expect(runLink(view)).toBeUndefined();
    expect(threadParts(view, "s1", { width: 80, now: T0, taskId: "step:exec-7:produce" }).run).toEqual(link);
    expect("run" in threadParts(view, "s1", { width: 80, now: T0 })).toBe(false);
    expect("run" in threadParts(view, "s1", { width: 80, now: T0, taskId: "agent:a1" })).toBe(false);
  });

  test("runLink: a cycle of parents ends the walk", () => {
    const view = viewOf(new Ops("s1").task(1, task("a", "A", "b")).task(2, task("b", "B", "a")));
    expect(runLink(view, "a")).toBeUndefined();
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
      { label: "New conversation", route: { page: "session", sid: "s2" } },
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
      phase: "loading",
      thread: [],
      live: [],
      running: false,
      limited: false,
      crumbs: [],
    });
  });

  /** What `store.open(sid)` makes before any snapshot: known only by id. */
  function placeholder(sid: string): SessionView | undefined {
    return sessionView(expectSnapshot(emptyViewState(), sid), sid);
  }

  test("awaitsSnapshot: no view, or the placeholder of an opened stream; never a session that had its snapshot", () => {
    expect(awaitsSnapshot(undefined)).toBe(true);
    expect(awaitsSnapshot(placeholder("s9"))).toBe(true);
    const view = viewOf(rich());
    expect(awaitsSnapshot(view)).toBe(false);
    // A gap (stale, lastSeq > 0) and a stream that starts over (rows stay) are not "loading".
    expect(awaitsSnapshot({ ...view, stale: true })).toBe(false);
    expect(awaitsSnapshot(sessionView(expectSnapshot(fold(rich()), "s1"), "s1"))).toBe(false);
  });

  test("threadPhase: loading, unreachable, refused and not found are four phases (web-next-rubric-04)", () => {
    const none = placeholder("s9");
    expect(threadPhase(none)).toBe("loading");
    expect(threadPhase(none, "connecting")).toBe("loading");
    expect(threadPhase(none, "open")).toBe("loading");
    expect(threadPhase(none, "retrying")).toBe("retrying");
    expect(threadPhase(none, "closed")).toBe("failed");
    expect(threadPhase(none, "closed", true)).toBe("failed");
    expect(threadPhase(none, "closed", false)).toBe("missing");
    expect(threadPhase(none, "retrying", false)).toBe("retrying");
    expect(threadPhase(undefined, "closed", false)).toBe("missing");
    for (const stream of ["connecting", "open", "retrying", "closed"] as const) {
      expect(threadPhase(viewOf(rich()), stream, false)).toBe("ready");
    }
  });

  test("threadParts: a session known only by id shows its phase, never the rows of an empty conversation", () => {
    const base = { thread: [], live: [], running: false, limited: false, crumbs: [] };
    const options = { width: 80, now: T0 };
    expect(threadParts(placeholder("s9"), "s9", options)).toEqual({ ...base, loading: true, phase: "loading" });
    expect(threadParts(placeholder("s9"), "s9", { ...options, stream: "retrying" })).toEqual({ ...base, loading: false, phase: "retrying" });
    expect(threadParts(placeholder("s9"), "s9", { ...options, stream: "closed" })).toEqual({ ...base, loading: false, phase: "failed" });
    expect(threadParts(placeholder("s9"), "s9", { ...options, stream: "closed", listed: false, taskId: "k" })).toEqual({
      ...base,
      loading: false,
      phase: "missing",
    });
    expect(threadParts(viewOf(rich()), "s1", { ...options, stream: "closed", listed: false }).phase).toBe("ready");
  });

  function failedTurn(kind: string, user = "fit the picks"): Ops {
    return new Ops("s1", { title: "Notes" })
      .turn(10, "t1", user)
      .op(11, "block.add", {
        block: { id: "e1", turnId: "t1", kind: "error", state: "failed", startedAt: T0 + 11, summary: "limit reached", error: { kind } },
      })
      .op(12, "turn.close", { turnId: "t1", status: "failed" });
  }

  test("turnRetry: the last turn failed at the model and its message can be sent again (web-next-rubric-25)", () => {
    for (const kind of ["rate_limit", "model", "timeout"]) {
      expect(turnRetry(viewOf(failedTurn(kind)))).toEqual({ turnId: "t1", text: "fit the picks" });
    }
    expect(turnRetry(viewOf(failedTurn("policy")))).toBeUndefined();
    expect(turnRetry(viewOf(failedTurn("bridge_exit")))).toBeUndefined();
    expect(turnRetry(viewOf(failedTurn("rate_limit", "  ")))).toBeUndefined();
    expect(turnRetry(viewOf(rich()))).toBeUndefined();
    expect(turnRetry(viewOf(new Ops("s1")))).toBeUndefined();
    // Not once a newer turn exists.
    expect(turnRetry(viewOf(failedTurn("rate_limit").turn(20, "t2", "again").endTurn(21, "t2")))).toBeUndefined();
  });

  test("threadParts: `retry` only for the session's Thread, and not while a turn runs", () => {
    const view = viewOf(failedTurn("rate_limit"));
    expect(threadParts(view, "s1", { width: 80, now: T0 }).retry).toEqual({ turnId: "t1", text: "fit the picks" });
    expect("retry" in threadParts(view, "s1", { width: 80, now: T0, taskId: "k" })).toBe(false);
    const running = viewOf(failedTurn("rate_limit").turn(20, "t2", "again"));
    expect("retry" in threadParts(running, "s1", { width: 80, now: T0 })).toBe(false);
    expect("retry" in threadParts(viewOf(rich()), "s1", { width: 80, now: T0 })).toBe(false);
  });

  test("threadParts: rows are the core's thread and live rows", () => {
    const view = viewOf(rich());
    const parts = threadParts(view, "s1", { width: 100, now: T0 + 100 });
    const rows = renderLines(view, 100, { now: T0 + 100, welcomeKeys: WELCOME_KEYS });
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
    const rows = renderLines(view, 90, { now: T0 + 100, expand: { b1: 2 }, focus: "b1", tzOffsetMin: 540, welcomeKeys: WELCOME_KEYS });
    expect(threadParts(view, "s1", options).thread).toEqual(rows.filter((r) => r.region === "thread"));
  });

  test("threadParts: a Task's Thread", () => {
    const view = viewOf(rich());
    const parts = threadParts(view, "s1", { width: 80, now: T0 + 100, taskId: "leaf" });
    const rows = renderLines(view, 80, { now: T0 + 100, taskId: "leaf", welcomeKeys: WELCOME_KEYS });
    expect(parts.thread).toEqual(rows.filter((r) => r.region === "thread"));
    expect(parts.running).toBe(false);
    expect(parts.ask?.id).toBe("a-leaf");
    expect(parts.crumbs.map((c) => c.label)).toEqual(["Notes", "team", "reviewer", "checker"]);
  });

  test("threadParts: the welcome of a new conversation names this app's keys, not the terminal's (web-next-rubric-05, web-next-persona-14)", () => {
    const parts = threadParts(viewOf(new Ops("s9", { title: "" })), "s9", { width: 100, now: T0 });
    const text = parts.thread.map((row) => row.spans.map((one) => one.text).join("")).join("\n");
    expect(text).toContain("Type to chat · / commands · Ctrl+K find a conversation · Alt+T activity · ? keys");
    for (const terminal of ["^K", "^T", "sessions", "tasks"]) expect(text).not.toContain(terminal);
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
