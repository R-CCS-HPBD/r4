/**
 * Plain mode is an append-only live transcript, not a turn-end dump: work
 * whose block has settled is printed even when a later tool is still running.
 */

import { describe, expect, test } from "bun:test";
import { Log, T0 } from "../../../r4-console-core/tests/render/fixtures";
import type { SessionView } from "../../../r4-console-core/src/view/index";
import { initialPrinter, printStep } from "../../src/shell2/plain/printer";
import { PlainSession, type PlainRuntime } from "../../src/shell2/plain/run";
import { plainTurns } from "../../src/shell2/plain/transcript";

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function liveLog(): Log {
  return new Log({ state: "working" })
    .turn(0, "t1", "inspect both inputs")
    .done([100, 100], "t1/context", "context", { summary: "2 passages · 4/20 tools" })
    .done([200, 300], "t1/thought", "thinking", { body: "Read the first input, then the second." })
    .done([400, 500], "t1/prose", "text", { body: "The first input is ready." })
    .tool([600, 700], "t1/tool-1", "read_file", "data/one.csv", "12 lines")
    .add(800, "t1/tool-2", "tool", { tool: { name: "read_file", primaryArg: "data/two.csv" } });
}

function harness(initial: SessionView) {
  let view = initial;
  const out: string[] = [];
  const runtime: PlainRuntime = {
    view: () => view,
    busy: () => view.session.state === "working",
    queued: () => [],
    submit: () => "sent",
    stop: () => true,
    answerApproval: () => undefined,
    answerQuestion: () => undefined,
    status: "up",
  };
  const session = new PlainSession({ runtime, write: (text) => out.push(text), width: () => 100, now: () => T0 + 900 });
  return {
    session,
    text: () => out.join(""),
    update(next: SessionView) {
      view = next;
      session.flush();
    },
  };
}

describe("plain incremental transcript", () => {
  test("thought, context, prose and tool 1 print once while tool 2 is still running", () => {
    const log = liveLog();
    const running = log.view();
    const turn = running.turns.byId.t1;
    expect(turn?.status).toBe("running");
    expect(turn?.blocks.find((block) => block.id === "t1/tool-1")?.state).toBe("ok");
    expect(turn?.blocks.find((block) => block.id === "t1/tool-2")?.state).toBe("running");

    const h = harness(running);
    h.session.flush();
    const during = h.text();
    // 2027-01-01 (UX review 2026-12-30, web-next-rubric-26): the context
    // row no longer counts tool schemas (`· 4/20 tools`).
    expect(during).toContain("context: 2 passages");
    expect(during).not.toContain("4/20 tools");
    expect(during).toContain("thought");
    expect(during).toContain("The first input is ready.");
    expect(during).toContain("read_file data/one.csv");
    expect(during).not.toContain("read_file data/two.csv");

    h.session.flush();
    expect(h.text()).toBe(during);

    log.close(900, "t1/tool-2", "ok", { tool: { name: "read_file", primaryArg: "data/two.csv", resultSize: "8 lines" } })
      .done([1000, 1100], "t1/final", "text", { body: "Both inputs agree." })
      .endTurn(1200, "t1", "done")
      .op(1200, "session.patch", { patch: { state: "idle" } });
    h.update(log.view());

    const finished = h.text();
    expect(finished).toContain("read_file data/two.csv");
    expect(finished).toContain("Both inputs agree.");
    for (const settled of ["context: 2 passages", "The first input is ready.", "read_file data/one.csv"]) {
      expect(occurrences(finished, settled)).toBe(1);
    }
  });

  test("a settled block keeps its identity when its presentation changes", () => {
    const log = liveLog();
    const before = initialPrinter();
    const beforeCopy = structuredClone(before);
    const frame = { turns: plainTurns(log.view(), 100, { now: T0 + 900 }), asks: [] };
    const first = printStep(before, frame);
    expect(before).toEqual(beforeCopy);
    expect(first.lines.join("\n")).toContain("context: 2 passages");

    log.op(850, "block.patch", { blockId: "t1/context", patch: { summary: "3 passages · 6/24 tools" } });
    const changed = printStep(first.state, { turns: plainTurns(log.view(), 100, { now: T0 + 1000 }), asks: [] });
    expect(changed.lines).toEqual([]);
    expect(changed.state.printedParts).toEqual(first.state.printedParts);
  });

  test("closing a long tool run does not repeat printed rows as a fold", () => {
    const log = new Log({ state: "working" }).turn(0, "t1", "read six inputs");
    for (let index = 1; index <= 5; index += 1) {
      log.tool([index * 10, index * 10 + 1], `t1/tool-${index}`, "read_file", `data/${index}.csv`, "1 line");
    }
    log.add(100, "t1/tool-6", "tool", { tool: { name: "read_file", primaryArg: "data/6.csv" } });
    const h = harness(log.view());
    h.session.flush();
    expect(h.text()).toContain("read_file data/1.csv");
    expect(h.text()).not.toContain("read_file data/6.csv");

    log.close(110, "t1/tool-6").endTurn(120, "t1", "done").op(120, "session.patch", { patch: { state: "idle" } });
    h.update(log.view());
    for (let index = 1; index <= 6; index += 1) {
      expect(occurrences(h.text(), `read_file data/${index}.csv`)).toBe(1);
    }
    expect(h.text()).not.toContain("6 tools · 6 reads");
  });
});
