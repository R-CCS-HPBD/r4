/**
 * The recorded bridge streams of lane UX-F1, folded through `project()` and
 * the reducer, against a golden state per recording
 * (tests/project/golden/<name>.state.json).
 *
 * Refresh after an intended change, then read the diff:
 *   R4_GOLDEN_UPDATE=1 bun test tests/project/replay.test.ts
 *
 * The golden file pins the whole state; the tests below it say in words
 * what the canonical turn must hold, so a refreshed file cannot hide a loss.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createProjection, project } from "../../src/project";
import { type Block, type ViewOp, OP_NAMES, applyOp, applyOps, emptyViewState, openAsks, turnsOf } from "../../src/view";
import { RECORDING_NAMES, SID, T0, blocksOf, recording, replay, wire } from "./helpers";

const GOLDEN = join(import.meta.dir, "golden");
const UPDATE = process.env.R4_GOLDEN_UPDATE === "1";

function golden(name: string, actual: unknown): unknown {
  const path = join(GOLDEN, `${name}.state.json`);
  const text = `${JSON.stringify(actual, null, 2)}\n`;
  if (UPDATE) writeFileSync(path, text);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
}

/** `kind state` plus what names the row. */
function row(block: Block): string {
  const what = block.tool ? `${block.tool.name} ${block.tool.primaryArg}` : block.summary;
  return [block.kind, block.state, what].filter(Boolean).join(" ");
}

describe("replay against the golden state", () => {
  test.each([...RECORDING_NAMES])("%s", (name) => {
    const { view } = replay(recording(name));
    const plain = JSON.parse(JSON.stringify(view));
    expect(plain).toEqual(golden(name, plain));
  });

  test.each([...RECORDING_NAMES])("%s folds cleanly: no gap, no dropped op, only contract ops", (name) => {
    const { view, ops } = replay(recording(name));
    expect(view.stale).toBe(false);
    expect(view.dropped).toBe(0);
    expect(view.lastSeq).toBe(ops.length);
    expect(ops.map((op) => op.seq)).toEqual(ops.map((_, index) => index + 1));
    expect(ops.filter((op) => !(OP_NAMES as readonly string[]).includes(op.op))).toEqual([]);
    expect(ops.every((op) => op.v === 1 && op.sid === SID && op.at >= T0)).toBe(true);
  });

  test("line by line and all at once give the same state", () => {
    const projection = createProjection();
    let state = emptyViewState();
    const all: ViewOp[] = [];
    for (const entry of recording("fx-rich")) {
      for (const op of project(projection, entry)) {
        state = applyOp(state, op);
        all.push(op);
      }
    }
    expect(state).toEqual(applyOps(emptyViewState(), all));
    expect(applyOps(state, all)).toBe(state);
  });
});

describe("fx-rich: the canonical turn", () => {
  const { view, ops } = replay(recording("fx-rich"));
  const turn = view.turns.byId.t1;
  const blocks = blocksOf(view, "t1");

  test("one turn of the session, with its user line and its usage", () => {
    expect(turnsOf(view).map((t) => t.id)).toEqual(["t1"]);
    expect(turn).toMatchObject({ user: "fx rich", status: "done", startedAt: T0, endedAt: T0 + 1940 });
    // 2026-12-24 (parity row G06): one entry per model round.
    const rounds = [9510, 10580, 12040, 13020].map((tokIn) => ({ tokIn, tokOut: 0 }));
    expect(turn?.usage).toEqual({ tokIn: 45150, tokOut: 0, cost: 0.0169, cited: 1, rounds });
    expect(view.session).toMatchObject({ id: SID, title: "fixture session", model: "fixture-model", mode: "chat", state: "idle", ctxPct: 10, detail: "full" });
  });

  test("blocks in arrival order, tool-first rounds read in order", () => {
    expect(blocks.map(row)).toEqual([
      "context ok 3 passages · skills code, residual-report · 31/125 tools",
      "thinking ok",
      "text ok",
      "tool ok file_read data/picks.csv",
      "tool ok file_read data/stations.csv",
      "tool ok grep_search residual",
      "tool ok list_dir fit_out",
      "tool ok glob_search **/*.py",
      "text ok",
      "tool blocked web_fetch https://example.org/ak135.json",
      "tool failed python_exec import fit",
      "tool ok shell_exec python src/fit.py --station all",
      "ask ok Which velocity model?",
      "text ok",
      "task ok check the fit residuals",
      "tool ok file_write fit_out/report.md",
      "text ok",
      // 2026-12-24 (parity row G01): the file the turn edited, before its sources.
      "artifact ok fit_out/report.md",
      "artifact ok ak135 travel-time tables",
    ]);
  });

  test("one context line for four selection records", () => {
    expect(blocks.filter((block) => block.kind === "context")).toHaveLength(1);
    const selections = recording("fx-rich").filter((entry) => (entry.line.event as { type?: string } | undefined)?.type === "tool_selection");
    expect(selections).toHaveLength(4);
  });

  test("thinking and text stream into one block each", () => {
    expect(blocks[1]?.body).toBe("The picks come first; then one fit per station. ");
    expect(blocks[2]?.body).toBe("I will read the picks, then fit per station. ");
    expect(blocks.filter((block) => block.kind === "text").at(-1)?.body).toStartWith("RICH-TURN-DONE\n\n## Residual fit");
  });

  test("a call pairs with its result by call id: argument from the event, size from the result", () => {
    const grep = blocks.find((block) => block.id === "t1:tool:call_fx_03");
    expect(grep?.tool).toEqual({ name: "grep_search", primaryArg: "residual", args: "pattern: residual\npath: src", resultSize: "2 lines" });
    expect(grep?.body).toBe("src/fit.py:12:def residuals(picks):\nsrc/fit.py:31:    return residuals(picks)");
    expect(grep).toMatchObject({ startedAt: T0 + 350, endedAt: T0 + 440 });
    const added = ops.find((op) => op.op === "block.add" && op.block.id === "t1:tool:call_fx_03");
    expect(added).toMatchObject({ block: { tool: { primaryArg: "" } } });
    expect(blocks.filter((block) => block.kind === "tool").every((block) => block.tool?.primaryArg !== "")).toBe(true);
  });

  test("a blocked call and a failed call are told apart and name their reason", () => {
    const blocked = blocks.find((block) => block.state === "blocked");
    expect(blocked).toMatchObject({ summary: "blocked by policy", error: { kind: "policy" }, tool: { name: "web_fetch" } });
    const failed = blocks.find((block) => block.state === "failed");
    expect(failed).toMatchObject({ summary: "timeout after 120s", error: { kind: "tool" }, tool: { name: "python_exec" } });
    expect(failed?.body).toStartWith("Error executing python_exec: timeout after 120s");
    expect(blocks.filter((block) => block.kind === "error")).toEqual([]);
  });

  test("the approval is a state of its tool block and resolves", () => {
    const shell = blocks.find((block) => block.tool?.name === "shell_exec");
    expect(shell).toMatchObject({ state: "ok", ref: { askId: "approval:1" } });
    expect(view.asks.byId["approval:1"]).toMatchObject({
      kind: "approval",
      state: "answered",
      answer: "once",
      blockId: shell?.id,
      prompt: "Run shell command: python src/fit.py --station all",
      preview: "python src/fit.py --station all",
      allowNote: false,
      options: [
        { id: "once", label: "Yes, once" },
        { id: "always", label: "Yes, always for shell_exec this session" },
        { id: "reject", label: "No" },
      ],
    });
    const waiting = ops.find((op) => op.op === "block.patch" && op.patch?.state === "waiting");
    expect(waiting).toMatchObject({ blockId: shell?.id, patch: { ref: { askId: "approval:1" } } });
  });

  test("the question is an ask block; its ask_user call has no tool row", () => {
    const ask = blocks.find((block) => block.kind === "ask");
    expect(ask).toMatchObject({ state: "ok", summary: "Which velocity model?", body: "1-D ak135", ref: { askId: "question:1" } });
    expect(view.asks.byId["question:1"]).toMatchObject({ kind: "question", state: "answered", answer: "1-D ak135", blockId: ask?.id });
    expect(view.asks.byId["question:1"]?.options.map((option) => option.label)).toEqual(["1-D ak135", "3-D local"]);
    expect(blocks.some((block) => block.tool?.name === "ask_user")).toBe(false);
    expect(openAsks(view)).toEqual([]);
  });

  test("needs_you while an Ask is open, working between, idle at the end", () => {
    const states = ops.flatMap((op) => (op.op === "session.patch" && op.patch.state ? [op.patch.state] : []));
    expect(states).toEqual(["working", "needs_you", "working", "needs_you", "working", "idle"]);
  });

  test("the sub-agent is one Task and one task block; its spawn call has no tool row", () => {
    expect(view.tasks.order).toEqual(["fxagent00001"]);
    expect(view.tasks.byId.fxagent00001).toEqual({
      id: "fxagent00001",
      sessionId: SID,
      kind: "agent",
      title: "check the fit residuals",
      state: "done",
      steerable: false,
      startedAt: T0 + 1540,
      endedAt: T0 + 1540 + 41000,
      activity: "residuals look gaussian",
    });
    const task = blocks.find((block) => block.kind === "task");
    expect(task).toMatchObject({ state: "ok", body: "residuals look gaussian", ref: { taskId: "fxagent00001" } });
    expect(blocks.some((block) => block.tool?.name === "async_agent_spawn")).toBe(false);
  });

  test("the sub-agent's event log is a turn of its Task, in the same block shapes", () => {
    const child = turnsOf(view, "fxagent00001");
    expect(child).toHaveLength(1);
    expect(child[0]).toMatchObject({ id: "fx-child-0001:t1", user: "check the fit residuals", status: "done", taskId: "fxagent00001" });
    expect(child[0]?.blocks.map(row)).toEqual(["tool ok file_read fit_out/residuals.csv", "text ok"]);
    expect(child[0]?.blocks[1]?.body).toBe("residuals look gaussian");
  });

  test("artifacts: the written file and the cited passage", () => {
    expect(view.artifacts.order).toEqual(["file:fit_out/report.md", "diff:fit_out/report.md", "cite:fx-artifact-ak135"]);
    expect(view.artifacts.byId["diff:fit_out/report.md"]).toMatchObject({ kind: "diff", title: "fit_out/report.md", ref: "fit_out/report.md", producedBy: { turnId: "t1" } });
    expect(view.artifacts.byId["file:fit_out/report.md"]).toMatchObject({ kind: "file", ref: "fit_out/report.md", producedBy: { turnId: "t1" } });
    expect(view.artifacts.byId["cite:fx-artifact-ak135"]).toMatchObject({ kind: "citation", title: "ak135 travel-time tables", ref: "S1" });
    expect(blocks.find((block) => block.ref?.artifactId === "cite:fx-artifact-ak135")).toMatchObject({
      id: "t1:cite8",
      turnId: "t1",
      state: "ok",
      summary: "ak135 travel-time tables",
      ref: { artifactId: "cite:fx-artifact-ak135" },
    });
    const registered = ops.findIndex((op) => op.op === "artifact.add" && op.artifact.id === "cite:fx-artifact-ak135");
    expect(ops[registered + 1]).toMatchObject({
      seq: (ops[registered]?.seq ?? 0) + 1,
      op: "block.add",
      block: { id: "t1:cite8", kind: "artifact", state: "ok", ref: { artifactId: "cite:fx-artifact-ak135" } },
    });
    // 2026-12-24 (parity row G23): the model that answered goes on the
    // context block as the turn closes.
    expect(ops[registered + 2]).toMatchObject({ op: "block.patch", blockId: "t1:b1", patch: { body: expect.stringContaining("model: fixture-model") } });
    expect(ops[registered + 3]?.op).toBe("turn.close");
    expect(ops.filter((op) => op.op === "block.add" && op.block.id === "t1:cite8")).toHaveLength(1);
  });

  test("no block is left running or waiting", () => {
    const all = view.turns.order.flatMap((id) => blocksOf(view, id));
    expect(all.filter((block) => block.state === "running" || block.state === "waiting")).toEqual([]);
  });
});

describe("sub-agent event pages", () => {
  test("duplicate ids project once while newer rows keep their arrival order", () => {
    const w = wire();
    w.init();
    const row = (id: number, event_type: string, message = "") => ({ id, event_type, message, data: {} });
    const page = (events: Record<string, unknown>[]) => ({
      session_id: "child-1",
      session: { id: "child-1", agent_id: "agent-1", task: "outer" },
      events,
    });
    const firstPage = [
      row(1, "session_start"),
      row(2, "response_chunk", "one"),
      row(2, "response_chunk", "duplicate"),
      row(3, "response_chunk", " two"),
    ];
    w.ok(w.request("inspect_subagent", { session_id: "child-1" }), page(firstPage));
    w.ok(w.request("inspect_subagent", { session_id: "child-1" }), page([
      ...firstPage,
      row(4, "response_chunk", " three"),
      row(5, "response_done"),
    ]));

    const { view } = replay(w.entries);
    const text = blocksOf(view, "child-1:t1").filter((block) => block.kind === "text");
    expect(text.map((block) => block.body)).toEqual(["one two three"]);
  });
});

describe("fx-work: team-up and workflow lines are not this module's", () => {
  test("only the session snapshot comes out", () => {
    const { ops, view } = replay(recording("fx-work"));
    expect(ops.map((op) => op.op)).toEqual(["session.snapshot"]);
    expect(view.tasks.order).toEqual([]);
  });
});
