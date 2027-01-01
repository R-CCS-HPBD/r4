/** The block grammar of plan section 2.5: one row per block, folded and expanded. */

import { describe, expect, test } from "bun:test";

import {
  type Row,
  type ThreadUi,
  DETAIL_LINES,
  blockLines,
  foldItems,
  foldSummary,
  isExpandable,
  linesText,
  makeCtx,
  rowText,
  spansWidth,
  turnRows,
} from "../../src/render";
import { type Block, type SessionView, type Turn, blockById, tableGet } from "../../src/view";
import { Log, T0, approval, approved, background, failedTurn, finished, rejected } from "./fixtures";

function block(view: SessionView, id: string): Block {
  return blockById(view, id) as Block;
}

function rowsOf(view: SessionView, id: string, ui: ThreadUi = {}, width = 80): string[] {
  return linesText(blockLines(block(view, id), makeCtx(view, width, ui)));
}

function turn(view: SessionView, id = "t1"): Turn {
  return tableGet(view.turns, id) as Turn;
}

function turnText(view: SessionView, ui: ThreadUi = {}, width = 80): string[] {
  return turnRows(turn(view), makeCtx(view, width, ui)).map(rowText);
}

describe("tool block", () => {
  test("running: label and a clock that ticks with `now`", () => {
    const view = new Log().turn(0, "t1", "go").add(1000, "t1/a", "tool", { tool: { name: "read_file", primaryArg: "data/picks.csv" } }).view();
    const at3 = rowsOf(view, "t1/a", { now: T0 + 4000 }, 44);
    expect(at3).toEqual([`⠋ read_file data/picks.csv${" ".repeat(12)}3s`]);
    expect(rowsOf(view, "t1/a", { now: T0 + 66_000 }, 44)[0]?.endsWith(" 1m05s")).toBe(true);
  });

  test("done: primary argument, size from the full result, elapsed", () => {
    const view = new Log()
      .turn(0, "t1", "go")
      .tool([0, 900], "t1/a", "read_file", "data/picks.csv", "40 lines")
      .add(1000, "t1/b", "tool", { tool: { name: "read_file", primaryArg: "big.log", resultSize: "2000 lines", truncated: true } })
      .close(1400, "t1/b")
      .view();
    expect(rowsOf(view, "t1/a")).toEqual(["✓ read_file data/picks.csv · 40 lines · 0.9s"]);
    expect(rowsOf(view, "t1/b")).toEqual(["✓ read_file big.log · ≥2000 lines · 0.4s"]);
  });

  test("a long argument is cut; the size and the time stay", () => {
    const view = new Log().turn(0, "t1", "go").tool([0, 900], "t1/a", "shell_exec", `python fit.py ${"--flag ".repeat(20)}`, "exit 0").view();
    const row = rowsOf(view, "t1/a", {}, 60)[0] as string;
    expect(row.endsWith("… · exit 0 · 0.9s")).toBe(true);
    expect(row.length).toBeLessThanOrEqual(56);
  });

  test("failed and blocked: the reason is wrapped, never cut", () => {
    const reason = "timeout after 120s while waiting for the solver to converge on the third station";
    const view = new Log()
      .turn(0, "t1", "go")
      .add(0, "t1/a", "tool", { tool: { name: "python_exec", primaryArg: "fit3d.py" } })
      .close(900, "t1/a", "failed", { summary: reason })
      .add(900, "t1/b", "tool", { tool: { name: "web_fetch", primaryArg: "example.org/model" } })
      .close(900, "t1/b", "blocked", { summary: "web access is off" })
      .view();
    const failed = rowsOf(view, "t1/a", {}, 50);
    expect(failed.length).toBeGreaterThan(1);
    expect(failed.join(" ").replace(/\s+/g, " ")).toBe(`✗ python_exec fit3d.py — ${reason}`);
    expect(rowsOf(view, "t1/b")).toEqual(["⊘ web_fetch example.org/model — web access is off"]);
  });

  test("awaiting approval, approved and rejected", () => {
    expect(rowsOf(approval().view, "t1/fit")).toEqual(["? shell_exec python fit.py --input data/picks.csv"]);
    expect(rowsOf(approved().view, "t1/fit")[0]).toStartWith("✓ shell_exec python fit.py --input data/picks.csv (approved once) · ");
    expect(rowsOf(rejected().view, "t1/fit")).toEqual(['✗ shell_exec python fit.py --input data/picks.csv (rejected: "use venv")']);
  });

  test("expanded: 20 lines and the count of the rest, then all of it", () => {
    const body = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n");
    const view = new Log().turn(0, "t1", "go").add(0, "t1/a", "tool", { tool: { name: "shell_exec", primaryArg: "make" }, body }).close(500, "t1/a").view();
    expect(rowsOf(view, "t1/a")).toHaveLength(1);
    const open = rowsOf(view, "t1/a", { expand: { "t1/a": 1 } });
    expect(open).toHaveLength(1 + DETAIL_LINES + 1);
    expect(open[1]).toBe("  │ line 1");
    expect(open[open.length - 1]).toBe("  … 10 more lines");
    const all = rowsOf(view, "t1/a", { expand: { "t1/a": 2 } });
    expect(all).toHaveLength(31);
    expect(all[30]).toBe("  │ line 30");
  });

  test("expanded: the call (its arguments), then the result (QA 2026-12-14)", () => {
    const tool = { name: "shell_exec", primaryArg: "make fit", args: "make fit\nmake report" };
    const view = new Log().turn(0, "t1", "go").add(0, "t1/a", "tool", { tool, body: "ok" }).close(500, "t1/a").view();
    expect(rowsOf(view, "t1/a")).toHaveLength(1);
    expect(rowsOf(view, "t1/a", { expand: { "t1/a": 1 } }).slice(1)).toEqual(["  │ make fit", "  │ make report", "  │ ok"]);
    const styles = blockLines(block(view, "t1/a"), makeCtx(view, 80, { detail: true })).slice(1).map((row) => row.spans.at(-1)?.style);
    expect(styles).toEqual(["code", "code", "dim"]);
    // A call with no result yet (a running or blocked tool) still opens.
    const bare = new Log().turn(0, "t1", "go").add(0, "t1/b", "tool", { tool }).close(1, "t1/b").view();
    expect(isExpandable(block(bare, "t1/b"))).toBe(true);
    expect(rowsOf(bare, "t1/b", { detail: true }).slice(1)).toEqual(["  │ make fit", "  │ make report"]);
  });

  test("a long output line continues, it is not cut", () => {
    const long = "x".repeat(200);
    const view = new Log().turn(0, "t1", "go").add(0, "t1/a", "tool", { tool: { name: "cat", primaryArg: "f" }, body: long }).close(1, "t1/a").view();
    const rows = rowsOf(view, "t1/a", { detail: true }, 60).slice(1);
    expect(rows.map((row) => row.replace(/^\s*│ (↪ )?/, "")).join("")).toBe(long);
    for (const row of rows) expect(row.length).toBeLessThanOrEqual(60);
  });
});

describe("thinking, text, context, plan, notice", () => {
  test("thinking: live with its last line, then folded, then the whole thought", () => {
    const log = new Log().turn(0, "t1", "go").add(200, "t1/th", "thinking", { body: "First the picks.\nThen the fit.\n" });
    expect(rowsOf(log.view(), "t1/th", { now: T0 + 4200 })).toEqual(["∴ thinking 4s  Then the fit."]);
    const view = log.close(1100, "t1/th").view();
    expect(rowsOf(view, "t1/th")).toEqual(["∴ thought 0.9s"]);
    expect(rowsOf(view, "t1/th", { expand: { "t1/th": 1 } })).toEqual(["∴ thought 0.9s", "  First the picks.", "  Then the fit."]);
  });

  test("a thought has no line cap when expanded", () => {
    const body = Array.from({ length: 80 }, (_, index) => `step ${index}`).join("\n");
    const view = new Log().turn(0, "t1", "go").done([0, 500], "t1/th", "thinking", { body }).view();
    expect(rowsOf(view, "t1/th", { detail: true })).toHaveLength(81);
  });

  test("interrupted text says so", () => {
    expect(rowsOf(failedTurn().view, "t1/text")).toEqual(["Starting the analysis. ┄ interrupted"]);
    expect(rowsOf(failedTurn().view, "t1/text", {}, 38)).toEqual(["Starting the analysis.", "┄ interrupted"]);
  });

  test("context, plan, notice and a kind this client does not know", () => {
    const view = new Log()
      .turn(0, "t1", "go")
      .done([0, 0], "t1/c", "context", { summary: "3 passages · 31/125 tools", body: "ttft 0.4s" })
      .add(0, "t1/p", "plan", { summary: "2/5 · now: fit per station", body: "[x] read picks\n[ ] fit per station" })
      .done([0, 0], "t1/n", "notice", { summary: "resumed from checkpoint 3" })
      .done([0, 0], "t1/h", "hologram", { summary: "" })
      .view();
    // 2027-01-01 (UX review 2026-12-30, web-next-rubric-26): the count of tool schemas is not a part of the row.
    expect(rowsOf(view, "t1/c")).toEqual(["· context: 3 passages"]);
    expect(rowsOf(view, "t1/c", { detail: true })).toEqual(["· context: 3 passages", "  │ ttft 0.4s"]);
    expect(rowsOf(view, "t1/p")).toEqual(["☑ plan 2/5 · now: fit per station"]);
    expect(rowsOf(view, "t1/p", { detail: true })).toHaveLength(3);
    expect(rowsOf(view, "t1/n")).toEqual(["· resumed from checkpoint 3"]);
    expect(rowsOf(view, "t1/h")).toEqual(["· hologram"]);
  });
});

describe("ask, artifact, task", () => {
  const question = () =>
    new Log()
      .turn(0, "t1", "go")
      .add(0, "t1/q", "ask", { state: "waiting", ref: { askId: "q1" } })
      .op(0, "ask.open", { ask: { id: "q1", kind: "question", prompt: "Which velocity model?", options: [{ id: "ak", label: "1-D ak135" }, { id: "ia", label: "iasp91" }], allowNote: false } });

  test("a question: open, answered with the option's label, expanded", () => {
    expect(rowsOf(question().view(), "t1/q")).toEqual(["? Which velocity model?"]);
    const answered = question().op(5000, "ask.resolve", { askId: "q1", answer: "ak" }).view();
    expect(rowsOf(answered, "t1/q")).toEqual(["? Which velocity model? → 1-D ak135"]);
    expect(rowsOf(answered, "t1/q", { detail: true })).toEqual(["? Which velocity model? → 1-D ak135", "  1 1-D ak135", "  2 iasp91"]);
    const free = question().op(5000, "ask.resolve", { askId: "q1", answer: "use my own" }).view();
    expect(rowsOf(free, "t1/q")).toEqual(["? Which velocity model? → use my own"]);
    const expired = question().op(5000, "ask.resolve", { askId: "q1", state: "expired" }).view();
    expect(rowsOf(expired, "t1/q")).toEqual(["? Which velocity model? → expired"]);
    // UX review 2026-12-30, web-next-rubric-12: the user's own dismissal read "→ expired".
    const dismissed = question().op(5000, "ask.resolve", { askId: "q1", state: "expired", dismissed: true }).view();
    expect(rowsOf(dismissed, "t1/q")).toEqual(["? Which velocity model? → dismissed"]);
  });

  test("an artifact names its title and kind", () => {
    expect(rowsOf(finished().view, "t1/fig")).toEqual(["▤ fit_out/residuals.png · figure"]);
  });

  test("an agent task: live, then one folded row, then its last blocks in place", () => {
    const live = new Log()
      .turn(0, "t1", "go")
      .task(0, { id: "k", kind: "agent", title: "reviewer", state: "running", activity: "check the fit residuals", startedAt: T0 })
      .add(0, "t1/k", "task", { ref: { taskId: "k" }, summary: "3 tools" })
      .view();
    expect(rowsOf(live, "t1/k", { now: T0 + 12_300 })).toEqual(["⤷ reviewer: check the fit residuals  ⠋ 12s · 3 tools"]);
    const { view } = finished();
    expect(rowsOf(view, "t1/rev")).toEqual(['⤷ reviewer ✓ 2.1s · 3 tools — "no outliers above 3 sigma"']);
    expect(rowsOf(view, "t1/rev", { expand: { "t1/rev": 1 } }).slice(1)).toEqual([
      "  ✓ read_file fit_out/report.md · 15 lines · 0.7s",
      "  No outliers above 3 sigma.",
    ]);
  });

  test("2026-12-25: a finished sub-agent says its result, not its title twice", () => {
    const done = (summary: string, activity?: string) =>
      new Log()
        .turn(0, "t1", "go")
        .task(0, { id: "k", kind: "agent", title: "check the units", state: "done", activity, startedAt: T0, endedAt: T0 + 41_000 })
        .add(0, "t1/k", "task", { ref: { taskId: "k" }, summary })
        .view();
    expect(rowsOf(done("check the units", "all units are SI"), "t1/k")).toEqual(["⤷ check the units ✓ 41s · all units are SI"]);
    expect(rowsOf(done("check the units"), "t1/k")).toEqual(["⤷ check the units ✓ 41s"]);
    expect(rowsOf(done("3 tools", "all units are SI"), "t1/k")).toEqual(["⤷ check the units ✓ 41s · 3 tools"]);
  });

  test("2026-12-25: a plan run that did a part of its work has the warning mark, not the tick", () => {
    const view = (activity: string) =>
      new Log()
        .turn(0, "t1", "go")
        .task(0, { id: "p", kind: "teamup", title: "fx-plan", state: "done", activity, progress: { n: 2, m: 3 }, external: { runId: "r1" } })
        .add(0, "t1/p", "task", { ref: { taskId: "p" } })
        .view();
    expect(rowsOf(view("partial · 1 failed"), "t1/p")).toEqual(["▶ teamup fx-plan ⊘ 2/3 partial · 1 failed"]);
    expect(rowsOf(view("900 tok"), "t1/p")).toEqual(["▶ teamup fx-plan ✓ 2/3 900 tok"]);
  });

  test("a task that waits for the user says so in words", () => {
    const view = new Log()
      .turn(0, "t1", "go")
      .task(0, { id: "k", kind: "agent", title: "reviewer", state: "waiting", activity: "wants to write fit.md", startedAt: T0 })
      .add(0, "t1/k", "task", { ref: { taskId: "k" } })
      .view();
    expect(rowsOf(view, "t1/k", { now: T0 + 21_000 })).toEqual(["⤷ reviewer: wants to write fit.md  ? 21s  ← needs you"]);
  });

  test("a running run shows its children, one row each, right-aligned clocks", () => {
    const { view, ui } = background();
    const rows = rowsOf(view, "t1/team", ui);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toStartWith("▶ teamup paper-review ");
    expect(rows[0]).toEndWith("⠋ 1/4 · 3m12s");
    expect(rows[3]).toMatch(/^ {2}⤷ reviewer {4}\? wants to write results\/fit\.md +← needs you {3}21s$/);
    expect(rows[4]).toBe("  ⤷ writer      ◦ waiting on experiment, reviewer");
    expect(new Set(rows.slice(0, 4).map((row) => row.length)).size).toBe(1);
  });

  test("a finished run folds to one row; expanded it lists its children", () => {
    const view = new Log()
      .turn(0, "t1", "go")
      .task(0, { id: "wf", kind: "workflow", title: "video-ai", state: "done", progress: { n: 7, m: 7 }, startedAt: T0, endedAt: T0 + 840_000 })
      .task(0, { id: "s1", parentId: "wf", kind: "step", title: "detect", state: "done", startedAt: T0, endedAt: T0 + 60_000 })
      .add(0, "t1/wf", "task", { ref: { taskId: "wf" } })
      .view();
    expect(rowsOf(view, "t1/wf")).toEqual(["▶ wf video-ai ✓ 7/7 · 14m"]);
    expect(rowsOf(view, "t1/wf", { detail: true })).toHaveLength(2);
  });

  test("a sleeping loop names its wake time; a task block without its Task is a dim row", () => {
    const view = new Log()
      .turn(0, "t1", "go")
      .task(0, { id: "lp", kind: "loop", title: "tune-lr", state: "running", startedAt: T0 })
      .task(0, { id: "it", parentId: "lp", kind: "iteration", title: "iteration 4", state: "sleeping", wakeAt: Date.UTC(2026, 10, 25, 2, 0) })
      .add(0, "t1/lp", "task", { ref: { taskId: "lp" } })
      .add(0, "t1/x", "task", { ref: { taskId: "nowhere" }, summary: "spawn" })
      .view();
    expect(rowsOf(view, "t1/lp", { now: T0 + 1000 })[1]).toBe("  ⤷ iteration 4  ◦ sleeping until 02:00");
    expect(rowsOf(view, "t1/x")).toEqual(["⤷ spawn"]);
  });
});

describe("error block", () => {
  test("typed, with a countdown that ticks and a line on what still works", () => {
    const { view } = failedTurn();
    // 2026-12-24 (parity row G17): the server's own lines come first, and
    // are there without opening the block.
    expect(rowsOf(view, "t1/err", { now: T0 + 4000 })).toEqual([
      "✗ model rate-limited (429) · retry in 17s",
      "  HTTP 429 from the model gateway",
      "  request id req_8f2c",
      "  R4 and your session are fine",
    ]);
    expect(rowsOf(view, "t1/err", { now: T0 + 20_500 })[0]).toBe("✗ model rate-limited (429) · retry in 1s");
    expect(rowsOf(view, "t1/err", { now: T0 + 60_000 })[0]).toBe("✗ model rate-limited (429)");
  });

  test("every kind has a name; only a bridge exit talks about the bridge failing", () => {
    const kinds = ["rate_limit", "auth", "model", "timeout", "tool", "policy", "bridge_exit"];
    const log = new Log().turn(0, "t1", "go");
    for (const kind of kinds) log.done([0, 0], `t1/${kind}`, "error", { error: { kind } }, "failed");
    const view = log.view();
    const heads = kinds.map((kind) => rowsOf(view, `t1/${kind}`)[0] as string);
    expect(heads).toEqual([
      "✗ model rate-limited",
      "✗ sign-in rejected",
      "✗ model error",
      "✗ model timed out",
      "✗ tool failed",
      "✗ blocked by policy",
      "✗ R4 bridge exited — enter restarts · /log details",
    ]);
    expect(heads.filter((head) => /bridge exited|bridge failed/.test(head))).toHaveLength(1);
  });
});

describe("fold rule", () => {
  const tools = (count: number, status = "done") => {
    const log = new Log().turn(0, "t1", "go");
    for (let index = 0; index < count; index += 1) log.tool([index * 200, index * 200 + 100], `t1/r${index}`, "read_file", `f${index}.csv`, "1 line");
    return status === "running" ? log : log.endTurn(5000, "t1", status);
  };

  test("more than 4 successful tools in a row fold; 4 do not", () => {
    expect(turnText(tools(4).view()).filter((row) => row.includes("read_file"))).toHaveLength(4);
    const folded = turnText(tools(5).view());
    expect(folded[1]).toBe("   ✓ 5 tools · 5 reads");
    expect(folded.some((row) => row.includes("read_file"))).toBe(false);
  });

  test("a running turn folds nothing", () => {
    expect(turnText(tools(9, "running").view()).filter((row) => row.includes("read_file"))).toHaveLength(9);
  });

  test("failures are never folded: a failed or blocked tool ends the run and stays a row", () => {
    const log = new Log().turn(0, "t1", "go");
    for (let index = 0; index < 5; index += 1) log.tool([0, 50], `t1/a${index}`, "read_file", `a${index}`);
    log.add(0, "t1/bad", "tool", { tool: { name: "python_exec", primaryArg: "fit.py" } }).close(10, "t1/bad", "failed", { summary: "exit 1" });
    for (let index = 0; index < 3; index += 1) log.tool([0, 50], `t1/b${index}`, "grep", `b${index}`);
    log.add(0, "t1/off", "tool", { tool: { name: "web_fetch", primaryArg: "x.org" } }).close(10, "t1/off", "blocked", { summary: "web access is off" });
    const view = log.endTurn(900, "t1", "done").view();
    const rows = turnText(view);
    expect(rows.slice(1, 3)).toEqual(["   ✓ 5 tools · 5 reads", "   ✗ python_exec fit.py — exit 1"]);
    expect(rows.filter((row) => row.includes("grep"))).toHaveLength(3);
    expect(rows).toContain("   ⊘ web_fetch x.org — web access is off");
    const items = foldItems(turn(view).blocks, true);
    expect(items.filter((item) => item.fold).flatMap((item) => (item.fold ? item.blocks : [])).every((b) => b.state === "ok")).toBe(true);
    expect(turnText(view, { detail: true })).toContain("   ✗ python_exec fit.py — exit 1");
  });

  test("the summary counts families in order of first use, with edit sizes", () => {
    const log = new Log().turn(0, "t1", "go");
    const calls: [string, string?][] = [
      ["read_file"], ["grep_search"], ["file_read"], ["write_file", "+10 −1"], ["edit_file", "+2 −2"],
      ["web_search"], ["list_dir"], ["shell_exec"], ["web_fetch"], ["think_hard"],
    ];
    calls.forEach(([name, size], index) => log.tool([0, 1], `t1/${index}`, name, "x", size));
    const blocks = turn(log.view()).blocks;
    expect(foldSummary(blocks)).toBe("10 tools · 2 reads · 2 searches · 2 edits (+12 −3) · 1 list · 1 command · 1 fetch · 1 other");
  });

  test("an open fold lists its tools under the summary row", () => {
    const rows = turnText(tools(5).view(), { expand: { "fold:t1/r0": 1 } });
    expect(rows.slice(1, 4)).toEqual(["   ✓ 5 tools · 5 reads", "     ✓ read_file f0.csv · 1 line · 0.1s", "     ✓ read_file f1.csv · 1 line · 0.1s"]);
  });
});

describe("turn", () => {
  test("a tool-first turn reads in arrival order", () => {
    const view = new Log()
      .turn(0, "t1", "fit the residuals")
      .tool([100, 300], "t1/ls", "list_files", "data/", "2 entries")
      .done([300, 900], "t1/th", "thinking", { body: "hm" })
      .done([900, 1200], "t1/tx", "text", { body: "Two files." })
      .tool([1200, 1500], "t1/rd", "read_file", "data/picks.csv", "40 lines")
      .done([1500, 1800], "t1/tx2", "text", { body: "Forty picks." })
      .endTurn(2000, "t1", "done")
      .view();
    expect(turnText(view)).toEqual([
      " › fit the residuals",
      "   ✓ list_files data/ · 2 entries · 0.2s",
      "   ∴ thought 0.6s",
      "   Two files.",
      "   ✓ read_file data/picks.csv · 40 lines · 0.3s",
      "   Forty picks.",
      "   └ ✓ 2.0s · 2 tools",
    ]);
  });

  test("the footer carries the turn's usage; a running turn has none", () => {
    const { view } = finished();
    const rows = turnText(view);
    // 2027-01-01 (web-next-rubric-13): the count carries the mark of its row.
    expect(rows[rows.length - 1]).toBe("   └ ✓ 6.7s · 6 tools, ✗ 1 failed · 23.0k tok · $0.012 · cited 1");
    const running = new Log().turn(0, "t1", "go").view();
    expect(turnText(running)).toEqual([" › go"]);
    const stopped = new Log().turn(0, "t1", "go").endTurn(3200, "t1", "stopped").view();
    expect(turnText(stopped)).toEqual([" › go", "   └ ■ stopped · 3.2s"]);
  });

  test("the user row: attachments as chips, wrapped under the mark, no row without a message", () => {
    const view = new Log().turn(0, "t1", "fit the residuals of every station and plot them", { attachments: ["picks.csv"] }).view();
    expect(turnText(view, {}, 40)).toEqual([" › fit the residuals of every station", "   and plot them [picks.csv]"]);
    expect(turnText(new Log().turn(0, "t1", "").view())).toEqual([]);
  });

  test("the time shows on the user row only after a gap of more than 5 minutes", () => {
    const view = new Log()
      .turn(0, "t1", "one").endTurn(1000, "t1", "done")
      .turn(200_000, "t2", "two").endTurn(201_000, "t2", "done")
      .turn(600_000, "t3", "three")
      .view();
    const ctx = makeCtx(view, 60, { tzOffsetMin: 540 });
    const [one, two, three] = ["t1", "t2", "t3"].map((id) => tableGet(view.turns, id) as Turn);
    expect(rowText(turnRows(two as Turn, ctx, one)[0] as Row)).toBe(" › two");
    const late = rowText(turnRows(three as Turn, ctx, two)[0] as Row);
    expect(late).toMatch(/^ › three +20:24$/);
    expect(late.length).toBe(ctx.avail + 3);
  });

  test("rows carry the block id, the expand flag and the focus bar", () => {
    const { view } = finished();
    const rows = turnRows(turn(view), makeCtx(view, 80, { focus: "t1/think" }));
    const byId = new Map(rows.filter((row) => row.id).map((row) => [row.id, row]));
    expect(rowText(byId.get("t1/think") as Row)).toBe("▌  ∴ thought 0.9s");
    expect(byId.get("t1/think")?.expandable).toBe(true);
    expect(byId.get("t1/text")?.expandable).toBe(false);
    expect(byId.get("fold:t1/ls")?.expandable).toBe(true);
    expect(byId.get("footer:t1")?.expandable).toBe(true);
    expect(rows.every((row) => row.region === "thread")).toBe(true);
    expect(rows.filter((row) => rowText(row).startsWith("▌"))).toHaveLength(1);
  });

  test("no row of a turn is wider than the thread column", () => {
    for (const width of [40, 60, 80, 120, 180]) {
      const { view, ui } = finished({ detail: true });
      for (const row of turnRows(turn(view), makeCtx(view, width, ui))) {
        expect(spansWidth(row.spans)).toBeLessThanOrEqual(width - 1);
      }
    }
  });
});
