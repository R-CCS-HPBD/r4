/**
 * Lane UX-S7 (task ux-s7-03): what plain mode prints next. Output is an
 * append-only log: nothing twice, a running turn's blocks wait for its end.
 */

import { describe, expect, test } from "bun:test";
import { initialPrinter, printStep } from "../../src/shell2/plain/printer";
import type { PlainAsk, PlainFrame, PlainTurn, PlainTurnStatus, PrinterState } from "../../src/shell2/plain/types";

function turn(id: string, status: PlainTurnStatus, body: string[] = [`${id} block`, `└ ${id} end`]): PlainTurn {
  return { id, status, lines: [`› ${id} user`, ...body], userCount: 1 };
}

function ask(id: string): PlainAsk {
  return { id, lines: [`? ${id}`, "  1 Yes", "  type 1 and enter, or /reject"] };
}

function frame(turns: PlainTurn[], asks: PlainAsk[] = []): PlainFrame {
  return { turns, asks };
}

/** Run frames one after the other; every line printed, in order. */
function run(frames: PlainFrame[]): { lines: string[]; state: PrinterState } {
  let state = initialPrinter();
  const lines: string[] = [];
  for (const one of frames) {
    const step = printStep(state, one);
    lines.push(...step.lines);
    state = step.state;
  }
  return { lines, state };
}

describe("plain printer (ux-s7-03)", () => {
  test("nothing printed at first", () => {
    expect(initialPrinter()).toEqual({ users: [], turns: [], asks: [], started: false, userTail: "" });
  });

  test("an empty frame prints nothing and starts nothing", () => {
    const step = printStep(initialPrinter(), frame([]));
    expect(step.lines).toEqual([]);
    expect(step.state.started).toBe(false);
  });

  test("a finished turn: user lines, then the rest, no blank before the first", () => {
    const step = printStep(initialPrinter(), frame([turn("t1", "done")]));
    expect(step.lines).toEqual(["› t1 user", "t1 block", "└ t1 end"]);
    expect(step.state).toEqual({ users: ["t1"], turns: ["t1"], asks: [], started: true, userTail: "" });
  });

  test("a running turn: its user lines at once, its blocks at its end", () => {
    const { lines, state } = run([
      frame([turn("t1", "running", ["t1 partial"])]),
      frame([turn("t1", "running", ["t1 partial", "t1 more"])]),
      frame([turn("t1", "failed", ["t1 partial", "t1 more", "✗ t1 failed"])]),
    ]);
    expect(lines).toEqual(["› t1 user", "t1 partial", "t1 more", "✗ t1 failed"]);
    expect(state.turns).toEqual(["t1"]);
  });

  test("nothing is printed twice", () => {
    const one = frame([turn("t1", "done")]);
    const { lines } = run([one, one, one]);
    expect(lines).toEqual(["› t1 user", "t1 block", "└ t1 end"]);
  });

  test("one empty line before each later turn, in the same step or a later one", () => {
    expect(printStep(initialPrinter(), frame([turn("t1", "done"), turn("t2", "stopped")])).lines).toEqual([
      "› t1 user",
      "t1 block",
      "└ t1 end",
      "",
      "› t2 user",
      "t2 block",
      "└ t2 end",
    ]);
    const { lines } = run([frame([turn("t1", "done")]), frame([turn("t1", "done"), turn("t2", "running")])]);
    expect(lines).toEqual(["› t1 user", "t1 block", "└ t1 end", "", "› t2 user"]);
  });

  test("an Ask: an empty line, then its lines, once", () => {
    const running = turn("t1", "running", []);
    const { lines, state } = run([frame([running]), frame([running], [ask("a1")]), frame([running], [ask("a1")])]);
    expect(lines).toEqual(["› t1 user", "", "? a1", "  1 Yes", "  type 1 and enter, or /reject"]);
    expect(state.asks).toEqual(["a1"]);
  });

  test("an Ask alone first: no empty line before it", () => {
    expect(printStep(initialPrinter(), frame([], [ask("a1")])).lines[0]).toBe("? a1");
  });

  test("turns before Asks within one step", () => {
    const lines = printStep(initialPrinter(), frame([turn("t1", "running", [])], [ask("a1")])).lines;
    expect(lines).toEqual(["› t1 user", "", "? a1", "  1 Yes", "  type 1 and enter, or /reject"]);
  });

  test("a turn that left the frame stays printed", () => {
    const { lines, state } = run([frame([turn("t1", "done")]), frame([]), frame([turn("t1", "done")])]);
    expect(lines).toEqual(["› t1 user", "t1 block", "└ t1 end"]);
    expect(state.users).toEqual(["t1"]);
  });

  test("the state given is never changed", () => {
    const before = initialPrinter();
    const copy = JSON.parse(JSON.stringify(before));
    printStep(before, frame([turn("t1", "done")], [ask("a1")]));
    expect(before).toEqual(copy);
  });

  test("a turn with no user lines still counts as started", () => {
    const silent: PlainTurn = { id: "t0", status: "done", lines: ["└ t0 end"], userCount: 0 };
    const { lines, state } = run([frame([silent]), frame([silent, turn("t1", "done")])]);
    expect(lines).toEqual(["└ t0 end", "", "› t1 user", "t1 block", "└ t1 end"]);
    expect(state.started).toBe(true);
  });

  test("a turn's blocks after an Ask it opened: an empty line first, not glued to the Ask's hint", () => {
    const running = turn("t1", "running", []);
    const { lines, state } = run([frame([running]), frame([running], [ask("a1")]), frame([turn("t1", "done")])]);
    expect(lines).toEqual(["› t1 user", "", "? a1", "  1 Yes", "  type 1 and enter, or /reject", "", "t1 block", "└ t1 end"]);
    expect(state.userTail).toBe("");
  });

  test("a turn's blocks right after its own user lines, in a later step: no empty line", () => {
    const { lines, state } = run([frame([turn("t1", "running", [])]), frame([turn("t1", "done")])]);
    expect(lines).toEqual(["› t1 user", "t1 block", "└ t1 end"]);
    expect(state.userTail).toBe("");
  });

  test("a later turn with no user lines still gets its empty line", () => {
    const silent: PlainTurn = { id: "t2", status: "done", lines: ["└ t2 end"], userCount: 0 };
    const { lines } = run([frame([turn("t1", "done"), silent])]);
    expect(lines).toEqual(["› t1 user", "t1 block", "└ t1 end", "", "└ t2 end"]);
  });
});
