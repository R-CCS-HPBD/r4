/**
 * What `project()` gained on 2026-12-24 for the next shell's Thread (the
 * parity wave, lane chat): edited files, the to-do list, the timing of a
 * turn, the ghost-update warning, the model that answered, the chips of a
 * prompt, what a citation carries, a resumed session's own times and rows.
 * Each test names the audit row it holds and fails on the code before it.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { detectFileChips, fileChipLabels } from "../../src/lib/file-chip";
import { STATE_CHANGE_TOOLS, textClaimsChange } from "../../src/lib/ghost-gate";
import { RETRIEVED_SUFFIX, citationNotes } from "../../src/lib/citation-mark";
import { GHOST_WARNING } from "../../src/project/closing";
import { QUEUED_NOT_SENT } from "../../src/project/history";
import { REMEDY_MAX, projectRemedy, remedyAsks, remedyLine } from "../../src/project/remedy";
import { parseTodos, todoSummary } from "../../src/project/todos";
import { taskTree } from "../../src/tasks/tree";
import { type Block, applyOps, sessionView, turnsOf } from "../../src/view";
import { REPO, T0, blocksOf, replay, wire } from "./helpers";

type Wire = ReturnType<typeof wire>;

const DIFF = ["--- a/src/fit.py", "+++ b/src/fit.py", "@@ -1,3 +1,3 @@", " import numpy", "-rms = 0", "+rms = fit(picks)", " print(rms)"].join("\n");

function started(prompt = "go"): { w: Wire; id: number } {
  const w = wire();
  w.init();
  return { w, id: w.turn(prompt) };
}

function call(w: Wire, callId: string, name: string, args: Record<string, unknown>, result: string): void {
  w.event("tool_call", "", { name, arguments: JSON.stringify(args), tool_call_id: callId });
  w.event("tool_result", result, { name, result, tool_call_id: callId });
}

function row(block: Block): string {
  return [block.kind, block.state, block.tool?.name ?? block.summary].join(" ");
}

describe("G01: the files a turn edited", () => {
  test("one row per edited file, with the diff the tool reported, added as the turn closes", () => {
    const { w, id } = started();
    call(w, "c1", "file_edit", { path: "./src/fit.py" }, `Edited src/fit.py\n${DIFF}`);
    w.event("response_chunk", "done editing");
    const open = replay(w.entries).view;
    expect(blocksOf(open, "t1").some((block) => block.kind === "artifact")).toBe(false);
    w.ok(id, { response: "done editing" });
    const { view } = replay(w.entries);
    const edit = blocksOf(view, "t1").find((block) => block.ref?.artifactId === "diff:src/fit.py");
    expect(edit).toMatchObject({ id: "t1:edit:src/fit.py", kind: "artifact", state: "ok", summary: "src/fit.py", body: DIFF });
    expect(view.artifacts.byId["diff:src/fit.py"]).toMatchObject({ kind: "diff", title: "src/fit.py", ref: "src/fit.py", producedBy: { turnId: "t1" } });
  });

  test("two edits of one file are one row; the later hunks follow the first diff", () => {
    const { w, id } = started();
    const second = ["--- a/src/fit.py", "+++ b/src/fit.py", "@@ -9,1 +9,1 @@", "-x = 1", "+x = 2"].join("\n");
    call(w, "c1", "file_edit", { path: "src/fit.py" }, `Edited\n${DIFF}`);
    call(w, "c2", "file_edit", { path: "src/fit.py" }, `Edited\n${second}`);
    call(w, "c3", "file_write", { path: "notes.md" }, "Written 12 bytes to notes.md");
    w.ok(id, { response: "ok" });
    const edits = blocksOf(replay(w.entries).view, "t1").filter((block) => block.id.includes(":edit:"));
    expect(edits.map((block) => block.summary)).toEqual(["src/fit.py", "notes.md"]);
    expect(edits[0]?.body).toBe(`${DIFF}\n@@ -9,1 +9,1 @@\n-x = 1\n+x = 2`);
    expect(edits[1]?.body).toBeUndefined();
  });

  test("the rows come after the answer and before its sources; a failed or stopped turn has them too", () => {
    const { w, id } = started();
    call(w, "c1", "file_write", { path: "a.md" }, "Written 3 bytes to a.md");
    w.ok(id, { response: "written", citations: [{ sid: "S1", title: "picks", artifact_id: "art-1" }] });
    expect(blocksOf(replay(w.entries).view, "t1").map(row)).toEqual(["tool ok file_write", "text ok ", "artifact ok a.md", "artifact ok picks"]);

    const failed = started();
    call(failed.w, "c1", "file_write", { path: "a.md" }, "Written 3 bytes to a.md");
    failed.w.fail(failed.id, { type: "APIError", message: "boom" });
    expect(blocksOf(replay(failed.w.entries).view, "t1").map(row)).toContain("artifact ok a.md");
  });

  test("a read-only tool, and a write that failed, leave no row", () => {
    const { w, id } = started();
    call(w, "c1", "file_read", { path: "a.md" }, "text");
    w.event("tool_call", "", { name: "file_write", arguments: '{"path":"b.md"}', tool_call_id: "c2" });
    w.event("tool_result", "Error executing file_write: denied", { name: "file_write", tool_call_id: "c2", status: "error", result: "Error executing file_write: denied" });
    w.ok(id, { response: "no" });
    expect(blocksOf(replay(w.entries).view, "t1").some((block) => block.kind === "artifact")).toBe(false);
  });
});

describe("G15 / TODO-1: the to-do list is one plan block", () => {
  const first = { items: [{ id: 1, title: "read the picks", status: "completed" }, { id: 2, title: "fit the residuals", status: "in-progress" }, { id: 3, title: "write the report", status: "not-started" }] };
  const last = { items: first.items.map((item) => ({ ...item, status: "completed" })) };

  test("the statuses of the tool and of other agents map to four states", () => {
    const items = parseTodos(JSON.stringify({ todos: [{ content: "a", status: "done" }, { task: "b", status: "in_progress" }, { title: "c", status: "pending" }, { title: "d", status: "cancelled" }, { status: "completed" }] }));
    expect(items).toEqual([{ text: "a", state: "done" }, { text: "b", state: "running" }, { text: "c", state: "pending" }, { text: "d", state: "cancelled" }]);
    expect(parseTodos('{"note":"no list"}')).toBeNull();
    expect(todoSummary(items ?? [])).toBe("1/4 done · ▶ b");
    expect(todoSummary([{ text: "a", state: "done" }, { text: "c", state: "pending" }])).toBe("1/2 done · next: c");
  });

  test("the first call adds the block, a later call changes it, and the call has no tool row", () => {
    const { w, id } = started();
    call(w, "c1", "todo_write", first, "Updated 3 todos");
    const mid = blocksOf(replay(w.entries).view, "t1");
    expect(mid.map(row)).toEqual(["plan running 1/3 done · ▶ fit the residuals"]);
    expect(mid[0]?.body).toBe("[x] read the picks\n[>] fit the residuals\n[ ] write the report");
    call(w, "c2", "todo_write", last, "Updated 3 todos");
    w.ok(id, { response: "the three steps are finished" });
    const blocks = blocksOf(replay(w.entries).view, "t1");
    expect(blocks.map(row)).toEqual(["plan ok 3/3 done", "text ok "]);
    expect(blocks[0]?.body).toBe("[x] read the picks\n[x] fit the residuals\n[x] write the report");
  });

  test("a turn that ends with an item left closes the list stopped, not done", () => {
    const { w, id } = started();
    call(w, "c1", "todo_write", first, "Updated 3 todos");
    w.ok(id, { response: "I stop here" });
    expect(blocksOf(replay(w.entries).view, "t1")[0]).toMatchObject({ kind: "plan", state: "stopped" });
  });

  test("a failed to-do call keeps its tool row", () => {
    const { w, id } = started();
    w.event("tool_call", "", { name: "todo_write", arguments: '{"note":"bad"}', tool_call_id: "c1" });
    w.event("tool_result", "Error executing todo_write: items required", { name: "todo_write", tool_call_id: "c1", status: "error", result: "Error executing todo_write: items required" });
    w.ok(id, { response: "hm" });
    expect(blocksOf(replay(w.entries).view, "t1").map(row)).toEqual(["tool failed todo_write", "text ok "]);
  });

  test("Tasks reads the block as the session's plan", () => {
    const { w } = started();
    call(w, "c1", "todo_write", first, "Updated 3 todos");
    const { view } = replay(w.entries);
    const plan = taskTree(view, { now: T0 }).find((node) => node.task.kind === "plan");
    expect(plan?.task).toMatchObject({ state: "running", activity: "1/3 done · ▶ fit the residuals" });
  });
});

describe("G06, G07: the timing and the price of a turn", () => {
  const cost = (w: Wire, turn: number, total: number, priced = true) =>
    w.envelope("cost", { model: "fx-model-b", turn_tokens: turn, total_tokens: total, cost_usd_turn: priced ? 0.002 : 0, cost_usd_total: priced ? 0.002 : 0, price_known: priced, context_used_tokens: 10, context_limit_tokens: 100 });

  test("time to the first token, and one entry per model round", () => {
    const { w, id } = started();
    w.event("response_start");
    w.event("response_chunk", "first ");
    cost(w, 100, 100);
    w.event("response_start");
    w.event("response_chunk", "second");
    cost(w, 250, 250);
    w.ok(id, { response: "first second" });
    const usage = replay(w.entries).view.turns.byId.t1?.usage;
    // The test wire's clock moves 10 ms a line: the turn opened at +30.
    expect(usage?.ttftMs).toBe(20);
    expect(usage?.rounds).toEqual([{ tokIn: 100, tokOut: 0, ttftMs: 10 }, { tokIn: 150, tokOut: 0, ttftMs: 10 }]);
  });

  test("an answer that came whole with the reply has no time to a first token", () => {
    const { w, id } = started();
    cost(w, 100, 100);
    w.ok(id, { response: "whole" });
    expect(replay(w.entries).view.turns.byId.t1?.usage).toEqual({ tokIn: 100, tokOut: 0, cost: 0.002 });
  });

  test("free and unknown prices omit the cost field; no cost line is no cost", () => {
    const { w, id } = started();
    cost(w, 100, 100, false);
    w.ok(id, { response: "a" });
    expect(replay(w.entries).view.turns.byId.t1?.usage).toEqual({ tokIn: 100, tokOut: 0 });
    const split = wire();
    split.init({}, { usage: { summary: { prompt_tokens: 10, completion_tokens: 5 } } });
    split.ok(split.turn("one"), { response: "a", state: { usage: { summary: { prompt_tokens: 30, completion_tokens: 9 } } } });
    expect(replay(split.entries).view.turns.byId.t1?.usage).toEqual({ tokIn: 20, tokOut: 4 });
  });

  // The tool schemas' tokens are in the wire's own words on the open
  // context row; the folded row stays as short as it was.
  test("the folded context line does not grow by the schema tokens", () => {
    const { w } = started();
    w.event("tool_selection", "125 tool schemas in request (~18.9k tokens)", { callable_tools: 31, wire_tools: 125, wire_schema_tokens: 18906 });
    const context = blocksOf(replay(w.entries).view, "t1")[0];
    expect(context?.summary).toBe("31/125 tools");
    expect(context?.body).toContain("~18.9k tokens");
  });

  test("G23: the model the cost lines named is the last line of the context block", () => {
    const { w, id } = started();
    w.event("tool_selection", "125 schemas", { callable_tools: 31, wire_tools: 125 });
    cost(w, 100, 100);
    w.ok(id, { response: "a" });
    expect(blocksOf(replay(w.entries).view, "t1")[0]?.body).toBe("125 schemas\nmodel: fx-model-b");
  });
});

describe("G14: an answer that reports a change no tool made", () => {
  test("a warning row when no state-changing tool ran", () => {
    const { w, id } = started();
    call(w, "c1", "file_read", { path: "a.py" }, "text");
    w.ok(id, { response: "I've updated the config to use the new solver." });
    const warning = blocksOf(replay(w.entries).view, "t1").at(-1);
    expect(warning).toMatchObject({ kind: "notice", state: "blocked", summary: GHOST_WARNING });
  });

  test("none when a tool changed something, when the turn failed, or for a canned reply", () => {
    const edited = started();
    call(edited.w, "c1", "file_edit", { path: "a.py" }, "Edited a.py");
    edited.w.ok(edited.id, { response: "I updated a.py." });
    const canned = started();
    canned.w.ok(canned.id, { response: "[Offline] I have saved nothing." });
    const plain = started();
    plain.w.ok(plain.id, { response: "The fit has not changed; I haven't edited anything." });
    for (const { w } of [edited, canned, plain]) {
      expect(blocksOf(replay(w.entries).view, "t1").some((block) => block.summary === GHOST_WARNING)).toBe(false);
    }
  });

  test("the claim patterns: the agent's own voice, not a negation", () => {
    expect(textClaimsChange("We have now added the test.")).toBe(true);
    expect(textClaimsChange("The file has been updated.")).toBe(true);
    expect(textClaimsChange("All done!")).toBe(true);
    expect(textClaimsChange("You could update the file.")).toBe(false);
    expect(textClaimsChange("")).toBe(false);
  });

  test("the tool set is the classic shell's", () => {
    // The classic set is not exported: read it from its source.
    const source = readFileSync(join(REPO, "packages", "r4-tui-v3", "src", "lib", "ghost-gate.ts"), "utf8");
    const literal = /const STATE_CHANGE_TOOLS = new Set\(\[([^\]]+)\]\)/.exec(source)?.[1] ?? "";
    const classic = [...literal.matchAll(/"([a-z_]+)"/g)].map((match) => match[1] as string);
    expect(classic.length).toBeGreaterThan(30);
    expect([...STATE_CHANGE_TOOLS].sort()).toEqual(classic.sort());
  });
});

describe("G37: the chips of a prompt", () => {
  test("the images and PDFs a prompt names are its attachments, numbered by kind", () => {
    const { w } = started("compare fig/a.png and fig/b.jpg with paper.pdf, then logo.svg");
    expect(turnsOf(replay(w.entries).view)[0]?.attachments).toEqual(["Image 1", "Image 2", "PDF 1", "SVG 1"]);
    expect(turnsOf(replay(started("no files here").w.entries).view)[0]?.attachments ?? []).toEqual([]);
  });

  test("the detection is the classic shell's", async () => {
    const classic = await import("../../../r4-tui-v3/src/lib/file-chip");
    const text = 'see "plots/x y.png", @scan.PDF (and a.gif), not notes.md';
    expect(detectFileChips(text)).toEqual(classic.detectFileChips(text));
    expect(fileChipLabels(text)).toEqual(["Image 1", "PDF 1", "Image 2"]);
  });
});

describe("Ci1 to Ci3: what a citation carries", () => {
  const citations = [
    { sid: "S1", title: "[S1] picks.csv", artifact_id: "art-1", kind: "cited", preview: "station  phase\nABC      P", source_id: "src-9", project_id: "fx-project" },
    { sid: "S2", title: "[S2] notes.md", kind: "retrieved", preview: "not used" },
  ];

  test("`cited` counts what the answer cited; a passage only retrieved says so", () => {
    const { w, id } = started();
    w.ok(id, { response: "see [S1]", citations });
    const { view } = replay(w.entries);
    expect(view.turns.byId.t1?.usage?.cited).toBeUndefined();
    const rows = blocksOf(view, "t1").filter((block) => block.kind === "artifact");
    expect(rows.map((block) => block.summary)).toEqual(["[S1] picks.csv", `[S2] notes.md${RETRIEVED_SUFFIX}`]);
  });

  test("with a cost line the count is in the usage: one cited of two shown", () => {
    const { w, id } = started();
    w.envelope("cost", { model: "m", turn_tokens: 10, total_tokens: 10, cost_usd_turn: 0, cost_usd_total: 0, price_known: true });
    w.ok(id, { response: "see [S1]", citations });
    expect(replay(w.entries).view.turns.byId.t1?.usage?.cited).toBe(1);
  });

  test("the preview and the fallback handles are the block's body", () => {
    const { w, id } = started();
    w.ok(id, { response: "see [S1]", citations });
    const body = blocksOf(replay(w.entries).view, "t1").find((block) => block.ref?.artifactId === "cite:art-1")?.body;
    expect(body).toBe("station phase ABC P\nsource: src-9\nproject: fx-project");
    expect(citationNotes(body)).toEqual({ preview: "station phase ABC P", sourceId: "src-9", projectId: "fx-project" });
    expect(citationNotes(undefined)).toEqual({ preview: "", sourceId: "", projectId: "" });
  });
});

describe("G16: a resumed session", () => {
  const messages = [
    { role: "user", content: "first", timestamp: "2026-11-23T10:00:00.000Z", metadata: { turn_id: "t1" } },
    { role: "assistant", content: "answer one", timestamp: "2026-11-23T10:00:42.500Z" },
    { role: "system", content: "model switched to fx-model-b\nby /model", timestamp: "2026-11-23T10:01:00.000Z" },
    { role: "user", content: "second" },
    { role: "assistant", content: "answer two" },
  ];

  test("a turn has the times of its messages; one without them has no duration", () => {
    const w = wire();
    w.init({}, { messages });
    const [one, two] = turnsOf(replay(w.entries).view);
    expect(one).toMatchObject({ id: "t1", startedAt: Date.parse("2026-11-23T10:00:00.000Z"), endedAt: Date.parse("2026-11-23T10:01:00.000Z") });
    expect(two?.endedAt).toBe(two?.startedAt as number);
  });

  test("a system row is kept as a notice of its turn", () => {
    const w = wire();
    w.init({}, { messages });
    const blocks = blocksOf(replay(w.entries).view, "t1");
    expect(blocks.map((block) => `${block.kind} ${block.summary || block.body}`)).toEqual(["text answer one", "notice model switched to fx-model-b"]);
    expect(blocks[1]?.body).toBe("by /model");
  });

  test("a window of the journal says so first; the whole journal says nothing", () => {
    const w = wire();
    w.init({}, { messages, total_messages: 1240, message_window: 200 });
    const first = turnsOf(replay(w.entries).view)[0];
    expect(first?.blocks[0]).toMatchObject({ kind: "notice", summary: "replay window: showing the last 200 of 1240 messages" });
    const whole = wire();
    whole.init({}, { messages, total_messages: 5, message_window: 200 });
    expect(turnsOf(replay(whole.entries).view).map((turn) => turn.id)).toEqual(["t1", "history-2"]);
  });

  test("the messages that were queued are shown, as the last rows", () => {
    const w = wire();
    w.init({ chat_queue: ["run the fit again", "then\nwrite the report", 7, ""] }, { messages });
    const last = turnsOf(replay(w.entries).view).at(-1);
    expect(last?.blocks.map((block) => block.summary)).toEqual([`${QUEUED_NOT_SENT}: run the fit again`, `${QUEUED_NOT_SENT}: then`]);
    expect(last?.blocks[1]?.body).toBe("then\nwrite the report");
  });
});

describe("G05: who asks for an approval, and why for this call only", () => {
  test("the agent, a tool never approved for the session, and a fence are parts of the reason", () => {
    const { w } = started();
    w.event("tool_call", "", { name: "job_cancel", arguments: '{"job_id":"7"}', tool_call_id: "c1" });
    w.out({ approval_request: { id: 3, tool: "job_cancel", description: "Cancel job 7?", agent: "reviewer", risk_tier: "never_auto", fence_reason: "outside the project" } });
    expect(replay(w.entries).view.asks.byId["approval:3"]?.reason).toBe(
      "asked by reviewer · never approved for the session: you answer this one each time · fenced: outside the project (this call only)",
    );
    const plain = started();
    plain.w.out({ approval_request: { id: 4, tool: "shell_exec", description: "Run it?", risk_tier: "risky" } });
    expect(replay(plain.w.entries).view.asks.byId["approval:4"]?.reason).toBeUndefined();
  });
});

describe("G17: the registry remediation of an error row", () => {
  test("a client looks up a new error row, not a bridge exit, and no more than a few", () => {
    const { w, id } = started();
    w.fail(id, { type: "APIError", message: "quota exceeded (R4-E-012)", hint: "wait a minute" });
    const { ops } = replay(w.entries);
    expect(remedyAsks(ops)).toEqual([{ blockId: "t1:b1", message: "quota exceeded (R4-E-012) wait a minute" }]);
    const exit = { op: "block.add", block: { id: "x", kind: "error", summary: "R4 bridge exited", error: { kind: "bridge_exit" } } };
    expect(remedyAsks([exit])).toEqual([]);
    const many = Array.from({ length: 5 }, (_, index) => ({ op: "block.add", block: { id: `e${index}`, kind: "error", summary: "boom" } }));
    expect(remedyAsks(many)).toHaveLength(REMEDY_MAX);
  });

  test("the reply is one line; no match is no line", () => {
    expect(remedyLine({ found: true, error_id: "R4-E-012", remediation: "raise the quota\n in /settings" })).toBe("? R4-E-012: raise the quota in /settings (/explain)");
    expect(remedyLine({ found: false, error_id: "R4-E-012", remediation: "x" })).toBe("");
    expect(remedyLine(undefined)).toBe("");
  });

  test("the line joins the hint of its block, as an op of the same projection", () => {
    const { w, id } = started();
    w.fail(id, { type: "APIError", message: "quota exceeded", hint: "wait a minute" });
    const { projection, state, ops } = replay(w.entries);
    const more = projectRemedy(projection, T0 + 500, "t1:b1", "? R4-E-012: raise the quota (/explain)");
    expect(more.map((op) => op.seq)).toEqual([ops.length + 1]);
    const view = sessionView(applyOps(state, more), projection.sid as string);
    expect(view?.dropped).toBe(0);
    expect(view?.turns.byId.t1?.blocks[0]?.body).toBe("wait a minute\n? R4-E-012: raise the quota (/explain)");
    expect(projectRemedy(projection, T0 + 600, "t1:b1", "")).toEqual([]);
  });
});
