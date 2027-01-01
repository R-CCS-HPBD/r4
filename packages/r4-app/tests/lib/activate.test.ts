/** lib/activate.ts: what a Thread row does when activated, if anything
 * (UX review 2026-12-30, web-next-persona-25). */

import { describe, expect, test } from "vitest";

import { activation, expandAfter } from "../../src/lib/activate";
import { type SessionView, renderLines, sessionView } from "../../src/ui";
import { Ops, T0 } from "../helpers";
import { fold } from "../helpers";

function viewOf(ops: Ops): SessionView {
  const view = sessionView(fold(ops), ops.sid);
  if (view === undefined) throw new Error("no view");
  return view;
}

const block = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({
  block: { id, turnId: "t1", kind, state: "ok", startedAt: T0, summary: id, ...extra },
});

const write = (id: string, path: string) =>
  block(id, "tool", { tool: { name: "file_write", primaryArg: path, args: `path: ${path}` }, body: "# Residual fit" });

function world(): SessionView {
  return viewOf(
    new Ops("s1")
      .turn(1, "t1", "fit")
      .op(2, "block.add", write("w1", "fit_out/report.md"))
      .op(3, "artifact.add", { artifact: { id: "f1", kind: "file", title: "fit_out/report.md", ref: "fit_out/report.md" } })
      .op(4, "block.add", block("a-file", "artifact", { ref: { artifactId: "f1" } }))
      .op(5, "artifact.add", { artifact: { id: "f2", kind: "figure", title: "fit_out/residuals.png", ref: "fit_out/residuals.png" } })
      .op(6, "block.add", block("a-orphan", "artifact", { ref: { artifactId: "f2" } }))
      .op(7, "artifact.add", { artifact: { id: "d1", kind: "diff", title: "fit.py", ref: "fit.py" } })
      .op(8, "block.add", block("a-diff", "artifact", { ref: { artifactId: "d1" }, body: "@@ -1 +1 @@\n-a\n+b" }))
      .op(8, "artifact.add", { artifact: { id: "d2", kind: "diff", title: "fit_out/report.md", ref: "fit_out/report.md" } })
      .op(8, "block.add", block("a-edited", "artifact", { ref: { artifactId: "d2" } }))
      .op(8, "artifact.add", { artifact: { id: "c1", kind: "citation", title: "[S1] tables", ref: "S1" } })
      .op(8, "block.add", block("a-cite", "artifact", { ref: { artifactId: "c1" }, body: "the passage" }))
      .op(8, "block.add", block("a-cite-bare", "artifact", { ref: { artifactId: "c1" } }))
      .op(9, "block.add", block("a-unknown", "artifact", { ref: { artifactId: "nope" } }))
      .task(10, { id: "wf1", kind: "workflow", title: "two_step", state: "running", steerable: false })
      .op(11, "block.add", block("t-run", "task", { ref: { taskId: "wf1" } }))
      .task(12, { id: "k1", kind: "agent", title: "explorer", state: "done", steerable: false })
      .op(13, "block.add", block("t-agent", "task", { ref: { taskId: "k1" } }))
      .op(14, "block.add", block("t-missing", "task", { ref: { taskId: "nope" } }))
      .op(15, "block.add", block("think", "thinking", { body: "hmm" }))
      .task(16, { id: "k2", kind: "agent", title: "quiet", state: "done", steerable: false })
      .op(17, "block.add", block("t-quiet", "task", { ref: { taskId: "k2" } }))
      .op(18, "turn.open", { turn: { id: "k1:t1", user: "explore", taskId: "k1" } })
      .endTurn(20, "t1"),
  );
}

describe("activation", () => {
  const view = world();

  test("the fixture draws these rows as expandable (the core's word)", () => {
    const ids = renderLines(view, 80, { now: T0 + 30 }).filter((row) => row.expandable).map((row) => row.id);
    for (const id of ["a-file", "a-orphan", "t-run", "t-missing"]) expect(ids).toContain(id);
  });

  test("a file row opens the tool call that wrote it", () => {
    expect(activation(view, "a-file")).toEqual({ kind: "reveal", ids: ["w1"] });
  });

  test("a file nothing in the turn wrote, and an unknown artifact, do nothing", () => {
    expect(activation(view, "a-orphan")).toBeUndefined();
    expect(activation(view, "a-unknown")).toBeUndefined();
  });

  test("an edit with its diff, and a citation with its passage, open in place", () => {
    expect(activation(view, "a-diff")).toEqual({ kind: "toggle", id: "a-diff" });
    expect(activation(view, "a-cite")).toEqual({ kind: "toggle", id: "a-cite" });
  });

  test("an edit that reported no diff (the review's `▤ fit_out/report.md · edited`) opens its write call", () => {
    expect(activation(view, "a-edited")).toEqual({ kind: "reveal", ids: ["w1"] });
  });

  test("a citation with no passage does nothing", () => {
    expect(activation(view, "a-cite-bare")).toBeUndefined();
  });

  test("a run goes to its Task thread; a sub-agent peeks; a missing Task does nothing", () => {
    expect(activation(view, "t-run")).toEqual({ kind: "task", taskId: "wf1" });
    expect(activation(view, "t-agent")).toEqual({ kind: "toggle", id: "t-agent" });
    // A sub-agent with no turn of its own has nothing to peek at.
    expect(activation(view, "t-quiet")).toEqual({ kind: "task", taskId: "k2" });
    expect(activation(view, "t-missing")).toBeUndefined();
  });

  test("other blocks, folds, footers and an unknown view toggle", () => {
    expect(activation(view, "think")).toEqual({ kind: "toggle", id: "think" });
    expect(activation(view, "fold:w1")).toEqual({ kind: "toggle", id: "fold:w1" });
    expect(activation(undefined, "x")).toEqual({ kind: "toggle", id: "x" });
  });

  test("a writer hidden in a fold is revealed with its fold", () => {
    const ops = new Ops("s1").turn(1, "t1", "fit");
    for (let i = 0; i < 5; i += 1) ops.op(2 + i, "block.add", write(`w${i}`, `out/${i}.md`));
    ops
      .op(8, "artifact.add", { artifact: { id: "f1", kind: "file", title: "3.md", ref: "out/3.md" } })
      .op(9, "block.add", block("a-file", "artifact", { ref: { artifactId: "f1" } }))
      .endTurn(20, "t1");
    expect(activation(viewOf(ops), "a-file")).toEqual({ kind: "reveal", ids: ["fold:w0", "w3"] });
  });
});

describe("expandAfter", () => {
  test("toggle flips one id", () => {
    const open = expandAfter({}, { kind: "toggle", id: "b1" });
    expect(open).toEqual({ b1: 1 });
    expect(expandAfter(open, { kind: "toggle", id: "b1" })).toEqual({});
  });

  test("reveal opens all; again closes the tool block only", () => {
    const act = { kind: "reveal" as const, ids: ["fold:w0", "w3"] };
    const open = expandAfter({ other: 1 }, act);
    expect(open).toEqual({ other: 1, "fold:w0": 1, w3: 1 });
    expect(expandAfter(open, act)).toEqual({ other: 1, "fold:w0": 1 });
  });

  test("task changes nothing", () => {
    const open = { b1: 1 };
    expect(expandAfter(open, { kind: "task", taskId: "k" })).toBe(open);
  });
});
