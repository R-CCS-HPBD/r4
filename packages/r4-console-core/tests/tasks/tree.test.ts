/**
 * The tree selector (plan section 2.6): session keying, parent nesting,
 * needs-you on every ancestor, ordering, the 60 s fold, the last 3
 * iterations, nothing capped, the plan node first.
 */

import { describe, expect, test } from "bun:test";

import { type TaskNode, askOwners, flattenNodes, nodePath, planTaskId, taskTree } from "../../src/tasks";
import { Log, MIN, NOW, SEC, T0, fold, job, mouse, outline, paperReview, treeOf, viewOf } from "./helpers";

function find(nodes: readonly TaskNode[], id: string): TaskNode {
  const node = flattenNodes(nodes).find((candidate) => candidate.task.id === id);
  if (!node) throw new Error(`no node ${id}`);
  return node;
}

function task(id: string, parentId?: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, parentId, kind: "agent", title: id, state: "running", ...fields };
}

/** A chain `c0 › c1 › … › c(n-1)`. */
function chainLog(length: number): Log {
  const log = new Log("s1");
  for (let i = 0; i < length; i += 1) log.task(task(`c${i}`, i === 0 ? undefined : `c${i - 1}`));
  return log;
}

describe("taskTree: keying and nesting", () => {
  test("children nest under their parent at every level", () => {
    expect(outline(treeOf(paperReview(), NOW))).toEqual([
      "plan:s1",
      "teamup:paper-review",
      "  role:reviewer",
      "  role:experiment",
      "    job:468124",
      "  role:writer",
      "  role:literature",
      "loop:tune-lr",
    ]);
  });

  test("each session has its own tree, even for the same Task id", () => {
    const a = new Log("s1").task(task("k1")).task(task("k2", "k1"));
    const b = new Log("s2").task(task("k1", undefined, { state: "done" }));
    const state = fold(a, b);
    expect(outline(taskTree(viewOf(state, "s1"), { now: NOW }))).toEqual(["k1", "  k2"]);
    expect(outline(taskTree(viewOf(state, "s2"), { now: NOW }))).toEqual(["k1"]);
    expect(taskTree(viewOf(state, "s2"), { now: NOW })[0]?.live).toBe(false);
  });

  test("a Task whose parent is not in the session is a root; it nests when the parent arrives", () => {
    const early = new Log("s1").task(task("child", "late"));
    expect(outline(treeOf(early, NOW))).toEqual(["child"]);
    expect(outline(treeOf(early.task(task("late")), NOW))).toEqual(["late", "  child"]);
  });

  test("a parent cycle and a self-parent stay visible", () => {
    const log = new Log("s1").task(task("a", "b")).task(task("b", "a")).task(task("c", "b")).task(task("self", "self"));
    const nodes = treeOf(log, NOW);
    expect(flattenNodes(nodes).map((node) => node.task.id).sort()).toEqual(["a", "b", "c", "self"]);
    expect(outline(nodes)).toEqual(["self", "a", "  b", "    c"]);
  });

  test("a session without Tasks has an empty tree", () => {
    expect(treeOf(new Log("s1"), NOW)).toEqual([]);
  });
});

describe("taskTree: nothing is capped", () => {
  test("200 children of one parent are all there, in arrival order", () => {
    const log = new Log("s1").task(task("root", undefined, { kind: "workflow" }));
    for (let i = 0; i < 200; i += 1) log.task(task(`s${i}`, "root", { kind: "step" }));
    const [root] = treeOf(log, NOW);
    expect(root?.children).toHaveLength(200);
    expect(root?.size).toBe(200);
    expect(root?.children.map((child) => child.task.id)).toEqual(Array.from({ length: 200 }, (_, i) => `s${i}`));
  });

  test("a chain 200 deep keeps every level", () => {
    const nodes = treeOf(chainLog(200), NOW);
    expect(flattenNodes(nodes)).toHaveLength(200);
    expect(find(nodes, "c199").depth).toBe(199);
    expect(nodePath(nodes, "c199")).toHaveLength(200);
  });
});

describe("taskTree: needs you", () => {
  test("an open Ask marks its node and every ancestor, and nothing else", () => {
    const nodes = treeOf(chainLog(6).task(task("side", "c1")).ask("q", NOW, "c5"), NOW);
    expect(find(nodes, "c5").ask?.id).toBe("q");
    expect(["c0", "c1", "c2", "c3", "c4"].map((id) => find(nodes, id).asksBelow)).toEqual([1, 1, 1, 1, 1]);
    expect(["c0", "c4"].map((id) => find(nodes, id).ask)).toEqual([undefined, undefined]);
    expect(find(nodes, "c5").asksBelow).toBe(0);
    expect(find(nodes, "side")).toMatchObject({ asksBelow: 0, ask: undefined });
  });

  test("an ancestor counts every Ask below it", () => {
    const log = chainLog(3).task(task("other", "c0")).ask("q1", NOW, "c2").ask("q2", NOW + 1, "other").ask("q3", NOW + 2, "c1");
    const nodes = treeOf(log, NOW);
    expect(find(nodes, "c0").asksBelow).toBe(3);
    expect(find(nodes, "c1")).toMatchObject({ asksBelow: 1, ask: { id: "q3" } });
  });

  test("answering the Ask clears the node and the whole path", () => {
    const nodes = treeOf(chainLog(4).ask("q", NOW, "c3").resolve("q", NOW + SEC), NOW + SEC);
    expect(flattenNodes(nodes).map((node) => node.asksBelow + (node.ask ? 1 : 0))).toEqual([0, 0, 0, 0]);
  });

  test("Task.askId points at an Ask that names no Task", () => {
    const log = new Log("s1").task(task("k", undefined, { askId: "q" })).ask("q", NOW);
    expect(treeOf(log, NOW)[0]?.ask?.id).toBe("q");
  });

  test("Task.askId to an Ask that is answered or unknown is not needs-you", () => {
    const log = new Log("s1").task(task("k", undefined, { state: "waiting", askId: "gone" }));
    expect(treeOf(log, NOW)[0]?.ask).toBeUndefined();
    const answered = new Log("s1").task(task("k", undefined, { askId: "q" })).ask("q", NOW).resolve("q", NOW);
    expect(treeOf(answered, NOW)[0]?.ask).toBeUndefined();
  });

  test("of two open Asks on one node the oldest is the node's", () => {
    const log = new Log("s1").task(task("k")).ask("newer", NOW + 5, "k").ask("older", NOW, "k");
    expect(treeOf(log, NOW)[0]?.ask?.id).toBe("older");
  });
});

describe("taskTree: order", () => {
  test("needs-you first, then running, waiting, sleeping, ended; arrival order inside a rank", () => {
    const log = new Log("s1")
      .task(task("done", undefined, { state: "done" }))
      .task(task("sleeping", undefined, { state: "sleeping" }))
      .task(task("queued", undefined, { state: "queued" }))
      .task(task("running-1"))
      .task(task("failed", undefined, { state: "failed" }))
      .task(task("waiting", undefined, { state: "waiting" }))
      .task(task("running-2"))
      .task(task("asks", undefined, { state: "waiting" }))
      .task(task("holds-an-ask", undefined, { state: "queued" }))
      .task(task("leaf", "holds-an-ask"))
      .ask("q1", NOW, "asks")
      .ask("q2", NOW, "leaf");
    expect(treeOf(log, NOW).map((node) => node.task.id)).toEqual([
      "asks",
      "holds-an-ask",
      "running-1",
      "running-2",
      "queued",
      "waiting",
      "sleeping",
      "done",
      "failed",
    ]);
  });

  test("an ended parent with live work below it ranks as running", () => {
    const log = new Log("s1").task(task("idle", undefined, { state: "queued" })).task(task("ended", undefined, { state: "done" })).task(task("child", "ended"));
    expect(treeOf(log, NOW).map((node) => node.task.id)).toEqual(["ended", "idle"]);
  });

  test("steps and iterations keep their sequence whatever their states", () => {
    const log = new Log("s1").task(task("wf", undefined, { kind: "workflow" }));
    ["done", "running", "queued", "failed"].forEach((state, i) => log.task(task(`s${i}`, "wf", { kind: "step", state })));
    expect(treeOf(log, NOW)[0]?.children.map((child) => child.task.id)).toEqual(["s0", "s1", "s2", "s3"]);
  });
});

describe("taskTree: a job nested under a run (2026-12-25)", () => {
  test("the steps keep the order of the definition; the other children follow, by rank", () => {
    const log = new Log("s1").task(task("wf", undefined, { kind: "workflow" }));
    log.task(task("job-done", "wf", { kind: "job", state: "done" }));
    ["done", "running", "queued", "failed"].forEach((state, i) => log.task(task(`s${i}`, "wf", { kind: "step", state })));
    log.task(task("job-live", "wf", { kind: "job" }));
    expect(treeOf(log, NOW)[0]?.children.map((child) => child.task.id)).toEqual(["s0", "s1", "s2", "s3", "job-live", "job-done"]);
  });
});

describe("taskTree: the 60 s fold", () => {
  const END = T0 + 10 * MIN;

  function ended(extra: Record<string, unknown> = {}): Log {
    return new Log("s1")
      .task(task("root", undefined, { state: "done", endedAt: END - 30 * SEC }))
      .task(task("child", "root", { state: "done", endedAt: END, ...extra }));
  }

  test("an ended subtree folds 60 s after its last end, not before", () => {
    expect(treeOf(ended(), END + 59_999)[0]).toMatchObject({ folded: false, endedAt: END });
    expect(treeOf(ended(), END + 60_000)[0]?.folded).toBe(true);
  });

  test("a fold hides nothing from the tree: the children are still there", () => {
    const [root] = treeOf(ended(), END + 5 * MIN);
    expect(root).toMatchObject({ folded: true, size: 1 });
    expect(root?.children.map((child) => child.task.id)).toEqual(["child"]);
  });

  test("a live node anywhere below keeps the subtree open", () => {
    const log = ended().task(task("grandchild", "child", { state: "sleeping" }));
    expect(flattenNodes(treeOf(log, END + 60 * MIN)).map((node) => node.folded)).toEqual([false, false, false]);
  });

  test("a subtree that does not say when it ended stays open", () => {
    expect(treeOf(ended({ endedAt: undefined }), END + 60 * MIN)[0]?.folded).toBe(false);
  });

  test("an open Ask inside keeps it open", () => {
    expect(treeOf(ended().ask("q", END, "child"), END + 60 * MIN)[0]?.folded).toBe(false);
  });

  test("an ended subtree folds inside a live parent too", () => {
    const log = new Log("s1").task(task("live")).task(task("sub", "live", { state: "failed", endedAt: END })).task(job("1", "sub", { state: "done", endedAt: END }));
    const nodes = treeOf(log, END + 2 * MIN);
    expect(outline(nodes)).toEqual(["live", "  sub [folded]", "    job:1"]);
  });

  test("the fold delay is an option", () => {
    expect(treeOf(ended(), END + 5 * SEC)[0]?.folded).toBe(false);
    const view = viewOf(fold(ended()), "s1");
    expect(taskTree(view, { now: END + 5 * SEC, foldAfterMs: 5 * SEC })[0]?.folded).toBe(true);
  });
});

describe("taskTree: the last 3 iterations of a loop stay open", () => {
  /** A loop with `count` ended iterations, each with one ended job. */
  function loop(count: number, state = "running"): Log {
    const log = new Log("s1").task(task("loop", undefined, { kind: "loop", state, endedAt: state === "done" ? T0 : undefined }));
    for (let i = 1; i <= count; i += 1) {
      log.task(task(`it${i}`, "loop", { kind: "iteration", state: "done", endedAt: T0 }));
      log.task(job(`${i}`, `it${i}`, { state: "done", endedAt: T0 }));
    }
    return log;
  }

  function foldedIds(nodes: readonly TaskNode[]): string[] {
    return flattenNodes(nodes).filter((node) => node.folded).map((node) => node.task.id);
  }

  test("of five ended iterations the two oldest fold", () => {
    expect(foldedIds(treeOf(loop(5), T0 + 60 * MIN))).toEqual(["it1", "it2"]);
  });

  test("three or fewer all stay open", () => {
    expect(foldedIds(treeOf(loop(3), T0 + 60 * MIN))).toEqual([]);
  });

  test("an ended loop folds as a whole; its last three iterations are open inside it", () => {
    expect(foldedIds(treeOf(loop(5, "done"), T0 + 60 * MIN))).toEqual(["loop", "it1", "it2"]);
  });

  test("the count is an option", () => {
    const view = viewOf(fold(loop(5)), "s1");
    expect(foldedIds(taskTree(view, { now: T0 + 60 * MIN, openIterations: 1 }))).toEqual(["it1", "it2", "it3", "it4"]);
  });
});

describe("taskTree: the plan node", () => {
  test("the session plan is the first node, built from the newest plan block", () => {
    const [plan] = treeOf(paperReview(), NOW);
    expect(plan?.task).toMatchObject({ id: planTaskId("s1"), kind: "plan", title: "plan", state: "done", activity: "3/5 to-dos" });
    expect(plan).toMatchObject({ live: false, children: [] });
  });

  test("a running plan block is a live plan node; a later block replaces it", () => {
    const log = new Log("s1").turn("t1", T0).block("t1", { id: "p1", kind: "plan", summary: "1/3" }, T0);
    expect(treeOf(log, NOW)[0]).toMatchObject({ live: true, task: { state: "running", activity: "1/3" } });
    log.block("t1", { id: "p2", kind: "plan", state: "ok", summary: "3/3" }, T0 + SEC);
    expect(treeOf(log, NOW).map((node) => node.task.activity)).toEqual(["3/3"]);
  });

  test("a plan gate on the block is the plan node's Ask", () => {
    const log = new Log("s1").turn("t1", T0).block("t1", { id: "p1", kind: "plan", state: "waiting", summary: "approve?" }, T0);
    log.push("ask.open", T0, { ask: { id: "gate", kind: "plan", prompt: "Start?", options: [], allowNote: false, blockId: "p1" } });
    expect(treeOf(log, NOW)[0]?.ask?.id).toBe("gate");
  });

  test("a session without a plan block has no plan node", () => {
    expect(treeOf(mouse(), NOW).map((node) => node.task.id)).toEqual(["workflow:video-ai"]);
  });
});

describe("nodePath", () => {
  test("the path from a root to a Task, and [] for an unknown id", () => {
    const nodes = treeOf(paperReview(), NOW);
    expect(nodePath(nodes, "job:468124").map((node) => node.task.id)).toEqual(["teamup:paper-review", "role:experiment", "job:468124"]);
    expect(nodePath(nodes, "nope")).toEqual([]);
  });
});

describe("taskTree: every open Ask is kept and counted", () => {
  test("two Asks on one child are two on the parent's badge", () => {
    const log = new Log("s1").task(task("p")).task(task("c", "p")).ask("new", NOW + 5, "c").ask("old", NOW, "c");
    const [parent] = treeOf(log, NOW);
    expect(parent?.asksBelow).toBe(2);
    expect(parent?.children[0]?.asks.map((ask) => ask.id)).toEqual(["old", "new"]);
    expect(parent?.children[0]?.ask?.id).toBe("old");
  });

  test("an Ask has one owner: the Task it names, else the Task that points at it", () => {
    const named = new Log("s1").task(task("a", undefined, { askId: "q" })).task(task("b")).ask("q", NOW, "b");
    expect(treeOf(named, NOW).map((node) => `${node.task.id} ${node.asks.length}`).sort()).toEqual(["a 0", "b 1"]);
    const gone = new Log("s1").task(task("a", undefined, { askId: "q" })).ask("q", NOW, "gone");
    expect(askOwners(treeOf(gone, NOW)).get("q")?.task.id).toBe("a");
  });

  test("an Ask of the session has no owner", () => {
    const log = new Log("s1").task(task("a")).ask("session", NOW).ask("lost", NOW, "gone");
    expect([...askOwners(treeOf(log, NOW)).keys()]).toEqual([]);
  });
});

describe("taskTree: a finished sequence folds", () => {
  const step = (id: string, fields: Record<string, unknown> = {}) => task(id, "wf", { kind: "step", state: "done", ...fields });

  test("an ended step without an end time ended with its run", () => {
    const log = new Log("s1").task(task("wf", undefined, { kind: "workflow", state: "done", endedAt: T0 })).task(step("s1")).task(step("s2", { state: "stopped" }));
    expect(treeOf(log, T0 + 59 * SEC)[0]).toMatchObject({ folded: false, endedAt: T0 });
    expect(treeOf(log, T0 + 60 * SEC)[0]).toMatchObject({ folded: true, size: 2 });
  });

  test("a step's own later end still counts", () => {
    const log = new Log("s1").task(task("wf", undefined, { kind: "workflow", state: "done", endedAt: T0 })).task(step("s1", { endedAt: T0 + 30 * SEC }));
    expect(treeOf(log, T0 + 60 * SEC)[0]).toMatchObject({ folded: false, endedAt: T0 + 30 * SEC });
  });

  test("only a step or an iteration takes its parent's end; a run without an end stays open", () => {
    const agent = new Log("s1").task(task("p", undefined, { state: "done", endedAt: T0 })).task(task("c", "p", { state: "done" }));
    expect(treeOf(agent, T0 + 5 * MIN)[0]).toMatchObject({ folded: false, endedAt: undefined });
    const open = new Log("s1").task(task("wf", undefined, { kind: "workflow", state: "done" })).task(step("s1"));
    expect(treeOf(open, T0 + 5 * MIN)[0]?.folded).toBe(false);
  });
});
