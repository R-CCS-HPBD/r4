/**
 * The Tasks list (plan section 2.6): Needs you / Running / Done over every
 * session, the focused session first, a filter, nothing capped.
 */

import { describe, expect, test } from "bun:test";

import { GATE_ACTIVITY, type TaskRowRef, type TaskSections, askQueue, attention, gateActivity, gatedRuns, headerAttention, renderTaskLines, sectionRows, taskSections } from "../../src/tasks";
import { Log, MIN, NOW, SEC, T0, fold, job, mouse, paperReview } from "./helpers";

/** The id of the row's node; `session` for an Ask no node owns. */
function ids(rows: readonly TaskRowRef[]): string[] {
  return rows.map((row) => `${"  ".repeat(row.depth)}${row.node?.task.id ?? "session"}`);
}

/** An open approval with every field of the op: a block, a Task, or neither. */
function openAsk(log: Log, id: string, at: number, fields: Record<string, unknown>): Log {
  return log.push("ask.open", at, { ask: { id, kind: "approval", prompt: `${id}?`, options: [], allowNote: false, ...fields } });
}

function sections(logs: Log[], extra: Record<string, unknown> = {}): TaskSections {
  return taskSections(fold(...logs), { now: NOW, focusSid: "s1", ...extra });
}

function node(id: string, parentId?: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, parentId, kind: "agent", title: id, state: "running", ...fields };
}

describe("taskSections", () => {
  test("the background-work screen of the plan: three sections", () => {
    const out = sections([paperReview(), mouse()]);
    expect(ids(out.needs)).toEqual(["role:reviewer"]);
    expect(ids(out.running)).toEqual([
      "teamup:paper-review",
      "  role:experiment",
      "    job:468124",
      "  role:writer",
      "loop:tune-lr",
      "workflow:video-ai",
    ]);
    expect(ids(out.done)).toEqual(["plan:s1", "  role:literature"]);
    expect(out.counts).toEqual({ needs: 1, running: 3, done: 2 });
  });

  test("a row says where it comes from", () => {
    const out = sections([paperReview(), mouse()]);
    expect(out.needs.map((row) => row.origin)).toEqual(["paper-review"]);
    expect(out.running.map((row) => row.origin)).toEqual(["this session", "", "", "", "this session", 'session "mouse"']);
    expect(out.done.map((row) => row.origin)).toEqual(["this session", ""]);
    expect(out.running.map((row) => row.sid)).toEqual(["s1", "s1", "s1", "s1", "s1", "s2"]);
  });

  test("the focused session comes first and the other is named", () => {
    const out = sections([paperReview(), mouse()], { focusSid: "s2" });
    expect(ids(out.running).filter((id) => !id.startsWith(" "))).toEqual(["workflow:video-ai", "teamup:paper-review", "loop:tune-lr"]);
    expect(out.running.map((row) => row.origin).filter((origin) => origin !== "")).toEqual(["this session", 'session "fit residuals"', 'session "fit residuals"']);
  });

  test("an Ask on a root without a parent comes from its session", () => {
    const out = sections([mouse().ask("q", NOW, "workflow:video-ai")], { focusSid: "s1" });
    expect(out.needs.map((row) => row.origin)).toEqual(['session "mouse"']);
    expect(ids(out.running)).toEqual([]);
    expect(out.counts).toEqual({ needs: 1, running: 1, done: 0 });
  });

  test("Needs you is ordered by the age of the Ask across sessions", () => {
    const s1 = paperReview().ask("young", NOW, "job:468124");
    const s2 = mouse().ask("old", T0, "workflow:video-ai");
    expect(ids(sections([s1, s2]).needs)).toEqual(["workflow:video-ai", "role:reviewer", "job:468124"]);
  });

  test("a node that asks and has rows below it stays in Running too", () => {
    const log = new Log("s1").task(node("parent")).task(node("child", "parent")).ask("q", NOW, "parent");
    const out = sections([log]);
    expect(ids(out.needs)).toEqual(["parent"]);
    expect(ids(out.running)).toEqual(["parent", "  child"]);
  });

  test("an ended child of a live parent moves to Done at its depth, with its subtree", () => {
    const log = new Log("s1")
      .task(node("live"))
      .task(node("sub", "live", { state: "failed", endedAt: NOW }))
      .task(job("1", "sub", { state: "done", endedAt: NOW }));
    const out = sections([log]);
    expect(ids(out.running)).toEqual(["live"]);
    expect(ids(out.done)).toEqual(["  sub", "    job:1"]);
    expect(out.counts.done).toBe(1);
  });

  test("a folded subtree is one row under Done", () => {
    const log = new Log("s1").task(node("root", undefined, { state: "done", endedAt: T0 })).task(node("child", "root", { state: "done", endedAt: T0 }));
    expect(ids(sections([log], { now: T0 + 59 * SEC }).done)).toEqual(["root", "  child"]);
    expect(ids(sections([log], { now: T0 + 60 * SEC }).done)).toEqual(["root"]);
  });

  test("ended steps stay in their run's sequence", () => {
    const log = new Log("s1").task(node("wf", undefined, { kind: "workflow" }));
    ["done", "done", "running", "queued"].forEach((state, i) => log.task(node(`s${i}`, "wf", { kind: "step", state, endedAt: state === "done" ? T0 : undefined })));
    log.task(job("7", "s0", { state: "done", endedAt: T0 }));
    const out = sections([log], { now: T0 + 30 * SEC });
    expect(ids(out.running)).toEqual(["wf", "  s0", "    job:7", "  s1", "  s2", "  s3"]);
    expect(out.done).toEqual([]);
    expect(ids(sections([log], { now: T0 + 5 * MIN }).running)).toEqual(["wf", "  s0", "  s1", "  s2", "  s3"]);
  });

  test("a live plan is listed under Running but is not counted as work", () => {
    const log = new Log("s1").turn("t1", T0).block("t1", { id: "p", kind: "plan", summary: "1/3" }, T0);
    const out = sections([log]);
    expect(ids(out.running)).toEqual(["plan:s1"]);
    expect(out.counts.running).toBe(0);
  });

  test("no Tasks, no rows", () => {
    expect(sectionRows(sections([new Log("s1")]))).toEqual([]);
  });

  test("nothing is capped: 500 roots give 500 rows", () => {
    const log = new Log("s1");
    for (let i = 0; i < 500; i += 1) log.task(node(`k${i}`, undefined, { state: i % 2 === 0 ? "running" : "done" }));
    const out = sections([log]);
    expect([out.running.length, out.done.length]).toEqual([250, 250]);
    expect(out.counts).toEqual({ needs: 0, running: 250, done: 250 });
  });
});

describe("taskSections: filter", () => {
  test("a match keeps its ancestors and drops its siblings", () => {
    const out = sections([paperReview(), mouse()], { filter: "468124" });
    expect(ids(sectionRows(out))).toEqual(["teamup:paper-review", "  role:experiment", "    job:468124"]);
  });

  test("the filter reads kind, title, activity and the Ask, in any case", () => {
    const match = (filter: string) => ids(sectionRows(sections([paperReview(), mouse()], { filter })));
    expect(match("DETECT")).toEqual(["workflow:video-ai"]);
    expect(match("loop")).toEqual(["loop:tune-lr"]);
    expect(match("fit.md")).toEqual(["role:reviewer", "teamup:paper-review"]);
    expect(match("  ")).toHaveLength(9);
    expect(match("no such thing")).toEqual([]);
  });

  test("a matching parent keeps its whole subtree", () => {
    const out = sections([paperReview()], { filter: "experiment" });
    expect(ids(out.running)).toEqual(["teamup:paper-review", "  role:experiment", "    job:468124"]);
  });
});

describe("sectionRows", () => {
  test("the cursor order is Needs you, Running, Done", () => {
    const out = sections([paperReview(), mouse()]);
    expect(sectionRows(out).map((row) => row.section)).toEqual(["needs", "running", "running", "running", "running", "running", "running", "done", "done"]);
  });
});

describe("taskSections: every open Ask has a row", () => {
  /** A running turn whose tool call waits for an approval (plan [80-C]). */
  function toolApproval(): Log {
    const log = new Log("s1").turn("t1", NOW - 5 * SEC).block("t1", { id: "b1", kind: "tool", summary: "bash rm -rf build" }, NOW - 4 * SEC);
    return openAsk(log, "ok", NOW - 3 * SEC, { blockId: "b1", prompt: "Run this command?" });
  }

  /** Two questions on one Task, and one that names a Task the session lacks. */
  function threeAsks(): Log {
    const log = new Log("s1").task(node("agent:a"));
    return log.ask("a1", NOW - 3 * SEC, "agent:a", "first?").ask("a2", NOW - 2 * SEC, "agent:a", "second?").ask("a3", NOW - SEC, "agent:gone", "third?");
  }

  test("an approval of the session's own turn is a row that comes from the session", () => {
    const state = fold(toolApproval());
    const out = taskSections(state, { now: NOW, focusSid: "s1" });
    expect(headerAttention(state, "s1")).toBe("1 running · 1 needs you");
    expect(out.needs.map((row) => [row.ask?.id, row.node, row.title, row.origin])).toEqual([["ok", undefined, "bash rm -rf build", "this session"]]);
    expect(out.counts.needs).toBe(attention(state).needsYou);
    const lines = renderTaskLines(state, 80, { now: NOW, focusSid: "s1" }).map((line) => line.trim().replace(/\s+/g, " "));
    expect(lines).toEqual(["NEEDS YOU (1)", "? bash rm -rf build Run this command? this session 3s"]);
  });

  test("an Ask without a block is named by its kind", () => {
    const out = sections([openAsk(new Log("s1"), "q", NOW, { kind: "question" })]);
    expect(out.needs.map((row) => `${row.title} | ${row.ask?.prompt}`)).toEqual(["question | q?"]);
  });

  test("two Asks on one Task and an Ask on an unknown Task are three rows", () => {
    const state = fold(threeAsks());
    const out = taskSections(state, { now: NOW, focusSid: "s1" });
    expect(out.needs.map((row) => `${row.node?.task.id ?? "session"} ${row.ask?.prompt} (${row.origin})`)).toEqual([
      "agent:a first? (this session)",
      "agent:a second? (this session)",
      "session third? (this session)",
    ]);
    expect(out.counts.needs).toBe(attention(state).needsYou);
    expect(out.counts.needs).toBe(3);
    expect(askQueue(state).map((entry) => `${entry.ask.id} ${entry.path.join(">")}`)).toEqual(["a1 agent:a", "a2 agent:a", "a3 "]);
  });

  test("the section holds what the header counts, across sessions", () => {
    const state = fold(paperReview().ask("s", NOW), threeAsks2(), mouse().ask("m", NOW, "workflow:video-ai"));
    const out = taskSections(state, { now: NOW, focusSid: "s1" });
    expect(out.counts.needs).toBe(attention(state).needsYou);
    expect(out.needs.map((row) => row.ask?.id)).toEqual(["a1", "x1", "x2", "s", "m"]);
  });

  function threeAsks2(): Log {
    return new Log("s3", "third").task(node("agent:x")).ask("x1", NOW - 2 * SEC, "agent:x").ask("x2", NOW - SEC, "agent:x");
  }

  test("a node with two Asks is listed once under Running when it has children", () => {
    const log = new Log("s1").task(node("p")).task(node("c", "p")).ask("q1", NOW, "p").ask("q2", NOW + 1, "p");
    const out = sections([log]);
    expect(ids(out.needs)).toEqual(["p", "p"]);
    expect(ids(out.running)).toEqual(["p", "  c"]);
  });

  test("the filter keeps a session Ask by its own words, a node's Ask with its node", () => {
    const logs = () => [toolApproval().task(node("agent:a")).ask("a1", NOW, "agent:a", "overwrite?")];
    expect(sections(logs(), { filter: "RM -RF" }).needs.map((row) => row.ask?.id)).toEqual(["ok"]);
    expect(sections(logs(), { filter: "this command" }).needs.map((row) => row.ask?.id)).toEqual(["ok"]);
    expect(sections(logs(), { filter: "overwrite" }).needs.map((row) => row.ask?.id)).toEqual(["a1"]);
    expect(sections(logs(), { filter: "nothing" }).needs).toEqual([]);
  });
});

/** Run `r1` parked at the manual gate of its step `train`. */
function gated(sid: string, fields: Record<string, unknown> = {}): Log {
  return new Log(sid, sid)
    .task(node("workflow:r1", undefined, { kind: "workflow", title: "fx@1.0.0", state: "waiting", activity: gateActivity("train"), progress: { n: 1, m: 3 }, startedAt: NOW - 9 * MIN, ...fields }))
    .task(node("step:r1:train", "workflow:r1", { kind: "step", title: "train", state: "waiting", activity: GATE_ACTIVITY, startedAt: NOW - 2 * MIN }));
}

describe("a run parked at a manual gate (2026-12-25)", () => {
  test("it is counted and listed under Needs you, with the step and the time it waits", () => {
    const state = fold(gated("s1"));
    const out = taskSections(state, { now: NOW, focusSid: "s1" });
    expect(attention(state)).toEqual({ running: 1, needsYou: 1 });
    expect(out.counts.needs).toBe(1);
    expect(out.needs.map((row) => [row.ask, row.node?.task.id])).toEqual([[undefined, "workflow:r1"]]);
    // It has steps below it, so it stays under Running, where it says it needs you.
    expect(ids(out.running)).toEqual(["workflow:r1", "  step:r1:train"]);
    const lines = renderTaskLines(state, 120, { now: NOW, focusSid: "s1" });
    expect(lines[1]).toMatch(/^ +\? wf fx@1\.0\.0 +waiting for approval at train +this session +2m00s$/);
    expect(lines[3]).toContain("← needs you");
  });

  test("Asks and gates share one order: the longest wait first, a gate without a time last", () => {
    const state = fold(gated("s1").ask("young", NOW - SEC).ask("old", NOW - 5 * MIN), new Log("s2").task(node("workflow:r2", undefined, { kind: "workflow", state: "waiting", activity: gateActivity("x") })));
    expect(taskSections(state, { now: NOW }).needs.map((row) => row.ask?.id ?? row.node?.task.id)).toEqual(["old", "workflow:r1", "young", "workflow:r2"]);
  });

  test("an ended run, a run that waits for something else, and a filtered one are not listed", () => {
    expect(sections([gated("s1", { state: "stopped" })]).needs).toEqual([]);
    expect(sections([new Log("s1").task(node("workflow:r1", undefined, { kind: "workflow", state: "waiting", activity: "train" }))]).needs).toEqual([]);
    expect(sections([gated("s1")], { filter: "nothing like it" }).needs).toEqual([]);
  });

  test("Ctrl+G has no Ask to open, so the gated runs are given", () => {
    const state = fold(gated("s1"), gated("s2"));
    expect(askQueue(state)).toEqual([]);
    expect(gatedRuns(state, "s2")).toEqual([{ sid: "s2", taskId: "workflow:r1" }]);
  });
});

describe("one row per Task over the sessions (2026-12-25)", () => {
  const loop = (state: string) => node("loop:l1", undefined, { kind: "loop", title: "tune", state, endedAt: state === "done" ? NOW : undefined });

  test("the copy of the session on screen wins, in the list and in the counts", () => {
    // s1 was on screen when the loop ran; since the switch the poll feeds s2.
    const state = fold(new Log("s1", "one").task(loop("running")), new Log("s2", "two").task(loop("done")));
    const out = taskSections(state, { now: NOW, focusSid: "s2" });
    expect([ids(out.running), ids(out.done)]).toEqual([[], ["loop:l1"]]);
    expect(out.counts).toEqual({ needs: 0, running: 0, done: 1 });
    expect(attention(state, "s2")).toEqual({ running: 0, needsYou: 0 });
    expect(headerAttention(state, "s2")).toBe("idle");
    // With s1 on screen its own copy is the one.
    expect(attention(state, "s1")).toEqual({ running: 1, needsYou: 0 });
  });

  test("a gated run several sessions keep needs you once", () => {
    const state = fold(gated("s1"), gated("s2"), gated("s3"));
    expect(attention(state, "s3")).toEqual({ running: 1, needsYou: 1 });
    expect(taskSections(state, { now: NOW, focusSid: "s3" }).needs.map((row) => row.sid)).toEqual(["s3"]);
  });

  test("a copy nested elsewhere goes too; what only the other session has stays", () => {
    const one = new Log("s1", "one").task(node("agent:a")).task(node("job:9", "agent:a", { kind: "job" })).task(node("agent:b"));
    const two = new Log("s2", "two").task(node("job:9", undefined, { kind: "job" }));
    const out = taskSections(fold(one, two), { now: NOW, focusSid: "s2" });
    expect(ids(out.running)).toEqual(["job:9", "agent:a", "agent:b"]);
    expect(out.running[1]?.node.size).toBe(0);
    expect(out.counts.running).toBe(3);
  });
});
