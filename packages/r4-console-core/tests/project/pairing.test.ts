/**
 * The pairing rules on hand-written wires: the cases the recordings do not
 * hold (a bridge without call ids, a stop, a dismissed question, a reply
 * with no events, an event-log poll that overlaps).
 */

import { describe, expect, test } from "bun:test";
import { ARGS_MAX, argsTextOf, createProjection, primaryArgOf, project, resultSizeOf } from "../../src/project";
import { type SessionView, sessionView, turnsOf } from "../../src/view";
import { SID, blocksOf, replay, wire } from "./helpers";

function toolRows(entries: ReturnType<typeof wire>["entries"]): string[] {
  const { view } = replay(entries);
  return blocksOf(view, "t1")
    .filter((block) => block.kind === "tool")
    .map((block) => `${block.tool?.name} ${block.tool?.primaryArg} ${block.state}`);
}

function contextSummary(data: Record<string, unknown>): string {
  const w = wire();
  w.init();
  w.turn("go");
  w.event("tool_selection", "", data);
  const { view } = replay(w.entries);
  return blocksOf(view, "t1").find((block) => block.kind === "context")?.summary ?? "";
}

describe("tool call ↔ result", () => {
  test("without call ids a result closes the oldest open call of that name", () => {
    const w = wire();
    w.init();
    w.turn("go");
    w.event("tool_call", "", { name: "file_read", arguments: '{"path":"a.txt"}' });
    w.event("tool_call", "", { name: "file_read", arguments: '{"path":"b.txt"}' });
    w.event("tool_result", "A", { name: "file_read", result: "A" });
    expect(toolRows(w.entries)).toEqual(["file_read a.txt ok", "file_read b.txt running"]);
  });

  test("parallel calls close by id, in any order", () => {
    const w = wire();
    w.init();
    w.turn("go");
    for (const id of ["c1", "c2"]) {
      w.envelope("tool_call_start", { tool_call_id: id, name: "file_read", args_summary: `${id}.txt` });
      w.event("tool_call", "", { name: "file_read", arguments: `{"path":"${id}.txt"}`, tool_call_id: id });
    }
    w.event("tool_result", "two", { name: "file_read", result: "two", tool_call_id: "c2" });
    expect(toolRows(w.entries)).toEqual(["file_read c1.txt running", "file_read c2.txt ok"]);
  });

  test("the envelope alone, or the event alone, makes exactly one block", () => {
    const w = wire();
    w.init();
    w.turn("go");
    w.envelope("tool_call_start", { tool_call_id: "c1", name: "list_dir", args_summary: "src" });
    w.event("tool_call", "", { name: "glob_search", arguments: '{"pattern":"*.py"}', tool_call_id: "c2" });
    w.envelope("tool_call_start", { tool_call_id: "", name: "list_dir", args_summary: "ignored" });
    expect(toolRows(w.entries)).toEqual(["list_dir src running", "glob_search *.py running"]);
  });

  test("a result with no announced call still gets its row", () => {
    const w = wire();
    w.init();
    w.turn("go");
    w.event("tool_result", "ok", { name: "list_dir", result: "a\nb", tool_call_id: "c9" });
    expect(toolRows(w.entries)).toEqual(["list_dir  ok"]);
  });

  test("a cancelled call is stopped, not ok", () => {
    const w = wire();
    w.init();
    w.turn("go");
    w.event("tool_call", "", { name: "shell_exec", arguments: '{"command":"sleep 99"}', tool_call_id: "c1" });
    w.event("tool_result", "cancelled", { name: "shell_exec", tool_call_id: "c1", status: "cancelled" });
    expect(toolRows(w.entries)).toEqual(["shell_exec sleep 99 stopped"]);
  });

  test("a spawn that fails before it spawned is shown, never hidden", () => {
    const w = wire();
    w.init();
    w.turn("go");
    w.event("tool_call", "", { name: "async_agent_spawn", arguments: '{"task":"check"}', tool_call_id: "c1" });
    w.event("error", "Error executing async_agent_spawn: no model", {});
    w.event("tool_result", "Error executing async_agent_spawn: no model", { name: "async_agent_spawn", tool_call_id: "c1", status: "error", result: "Error executing async_agent_spawn: no model" });
    const { view } = replay(w.entries);
    expect(blocksOf(view, "t1").map((block) => `${block.kind} ${block.state} ${block.summary}`)).toEqual(["tool failed no model"]);
    expect(blocksOf(view, "t1")[0]?.tool).toEqual({ name: "async_agent_spawn", primaryArg: "check", args: "check" });
  });

  test("an error event that no tool result repeats is an error row", () => {
    const w = wire();
    w.init();
    w.turn("go");
    w.event("error", "model returned 401 Unauthorized", {});
    const { view } = replay(w.entries);
    expect(blocksOf(view, "t1")[0]).toMatchObject({ kind: "error", state: "failed", error: { kind: "auth" } });
  });

  test("a written figure is a figure artifact; a failed write registers nothing", () => {
    const w = wire();
    w.init();
    w.turn("go");
    w.event("tool_call", "", { name: "file_write", arguments: '{"path":"out/fit.png","content":"…"}', tool_call_id: "c1" });
    w.event("tool_result", "Wrote out/fit.png", { name: "file_write", tool_call_id: "c1", result: "Wrote out/fit.png" });
    w.event("tool_call", "", { name: "file_edit", arguments: '{"path":"ro.txt"}', tool_call_id: "c2" });
    w.event("tool_result", "Error executing file_edit: read-only", { name: "file_edit", tool_call_id: "c2", status: "error" });
    const { view } = replay(w.entries);
    expect(view.artifacts.order).toEqual(["file:out/fit.png"]);
    expect(view.artifacts.byId["file:out/fit.png"]?.kind).toBe("figure");
  });

  test("the primary argument and the result size", () => {
    expect(primaryArgOf('{"path":"src","pattern":"residual"}')).toBe("residual");
    expect(primaryArgOf('{"code":"import fit\\nfit.run()"}')).toBe("import fit");
    expect(primaryArgOf('{"limit":3,"note":"first string"}')).toBe("first string");
    expect(primaryArgOf("not json")).toBe("");
    expect(primaryArgOf(undefined)).toBe("");
    expect(resultSizeOf("a\nb\nc\n", 0)).toBe("3 lines");
    expect(resultSizeOf("1-D ak135", 9)).toBe("9 chars");
    expect(resultSizeOf("abc", 0)).toBe("3 chars");
  });

  test("the arguments text: the whole call, cut at ARGS_MAX (QA 2026-12-14)", () => {
    expect(argsTextOf('{"code":"import fit\\nfit.run()"}')).toBe("import fit\nfit.run()");
    expect(argsTextOf('{"path":"src","pattern":"residual","limit":3,"deep":{"a":[1,true]},"skip":null,"empty":""}')).toBe(
      'path: src\npattern: residual\nlimit: 3\ndeep: {"a":[1,true]}',
    );
    expect(argsTextOf('{"limit":3}')).toBe("limit: 3");
    expect(argsTextOf("not json")).toBe("");
    expect(argsTextOf(undefined)).toBe("");
    const long = argsTextOf(JSON.stringify({ code: `${"x".repeat(ARGS_MAX - 1)}😀tail` }));
    expect(long).toBe(`${"x".repeat(ARGS_MAX - 1)}\n… 6 more chars`);
  });

  test("the event's arguments reach the block, and stay on it when it closes", () => {
    const w = wire();
    w.init();
    w.turn("go");
    w.event("tool_call", "", { name: "shell_exec", arguments: '{"command":"make fit\\nmake report","timeout":60}', tool_call_id: "c1" });
    const open = replay(w.entries).view;
    expect(blocksOf(open, "t1")[0]?.tool).toEqual({ name: "shell_exec", primaryArg: "make fit", args: "command: make fit\nmake report\ntimeout: 60" });
    w.event("tool_result", "ok", { name: "shell_exec", tool_call_id: "c1", result: "ok" });
    expect(blocksOf(replay(w.entries).view, "t1")[0]?.tool?.args).toBe("command: make fit\nmake report\ntimeout: 60");
  });

  test("a truncated result says so", () => {
    const w = wire();
    w.init();
    w.turn("go");
    w.event("tool_call", "", { name: "file_read", arguments: '{"path":"big.csv"}', tool_call_id: "c1" });
    w.event("tool_result", "a", { name: "file_read", tool_call_id: "c1", result: "a\nb", result_truncated: true, result_chars: 90000 });
    const { view } = replay(w.entries);
    expect(blocksOf(view, "t1")[0]?.tool).toEqual({ name: "file_read", primaryArg: "big.csv", args: "big.csv", resultSize: "2 lines", truncated: true });
  });
});

describe("tool selection context", () => {
  test("zero measured counts and selected skills render without stale fallback totals", () => {
    expect(
      contextSummary({
        callable_tools: 0,
        candidate_tools: 7,
        wire_tools: 0,
        available_tools: 9,
        selected_skills: ["code"],
      }),
    ).toBe("skills code · 0/0 tools");
  });

  test.each([
    ["absent", { candidate_tools: 7, available_tools: 9 }],
    ["null", { callable_tools: null, candidate_tools: 7, wire_tools: null, available_tools: 9 }],
  ])("%s primary counts retain their fallbacks", (_primary, data) => {
    expect(contextSummary(data)).toBe("7/9 tools");
  });
});

describe("turns", () => {
  test("a bridge that names no turn still gets one, with the user line", () => {
    const w = wire();
    w.init();
    const id = w.request("send_message", { text: "hello" });
    w.event("response_chunk", "Hi.");
    w.ok(id, { response: "Hi." });
    const { view } = replay(w.entries);
    expect(turnsOf(view)).toHaveLength(1);
    expect(turnsOf(view)[0]).toMatchObject({ id: "turn-1", user: "hello", status: "done" });
    expect(turnsOf(view)[0]?.blocks.map((block) => block.body)).toEqual(["Hi."]);
  });

  test("a reply with no events carries the whole answer", () => {
    const w = wire();
    w.init();
    w.ok(w.request("send_message", { text: "hello" }), { response: "Hi." });
    const { view } = replay(w.entries);
    expect(turnsOf(view)[0]).toMatchObject({ user: "hello", status: "done" });
    expect(turnsOf(view)[0]?.blocks.map((block) => `${block.kind} ${block.body}`)).toEqual(["text Hi."]);
  });

  test("each citation pairs its registry Artifact with one semantic block", () => {
    const w = wire();
    w.init();
    w.ok(w.turn("go"), {
      response: "answer [S1] [S2]",
      citations: [
        { sid: "S1", artifact_id: "art-1", title: "travel-time tables" },
        { sid: "S2", title: "residual notes" },
      ],
    });
    const { view, ops } = replay(w.entries);
    expect(blocksOf(view, "t1").map((block) => ({ id: block.id, kind: block.kind, state: block.state, ref: block.ref }))).toEqual([
      { id: "t1:b1", kind: "text", state: "ok", ref: undefined },
      { id: "t1:cite2", kind: "artifact", state: "ok", ref: { artifactId: "cite:art-1" } },
      { id: "t1:cite3", kind: "artifact", state: "ok", ref: { artifactId: "cite:S2" } },
    ]);
    const names = ops.filter((op) => op.op === "artifact.add" || op.op === "block.add").map((op) => op.op);
    expect(names).toEqual(["block.add", "artifact.add", "block.add", "artifact.add", "block.add"]);
    expect(blocksOf(view, "t1").filter((block) => block.kind === "artifact")).toHaveLength(2);
  });

  test("a slash command that ran no turn opens none", () => {
    const w = wire();
    w.init();
    w.ok(w.request("dispatch_slash_command", { command: "/status" }), { ok: true });
    w.turn("next");
    const { view } = replay(w.entries);
    expect(turnsOf(view).map((turn) => turn.user)).toEqual(["next"]);
  });

  test("a slash command that cleared the conversation answers a fresh snapshot", () => {
    const w = wire();
    w.init();
    w.ok(w.turn("old"), { response: "old answer" });
    const state = { session: { id: SID, name: "fixture session", model: "fixture-model" }, config: { project_id: "example" }, messages: [] };
    w.ok(w.request("dispatch_slash_command", { command: "/clear" }), { handled: true, cleared: true, output: [], state });
    const { view, ops } = replay(w.entries);
    expect(ops.at(-1)?.op).toBe("session.snapshot");
    expect(turnsOf(view)).toEqual([]);
    expect(view.stale).toBe(false);
  });

  test("response_done is printed only when the round streamed nothing", () => {
    const w = wire();
    w.init();
    w.turn("go");
    w.event("response_start");
    w.event("response_chunk", "streamed");
    w.event("response_done", "streamed");
    w.event("response_start");
    w.event("response_done", "digest");
    const { view } = replay(w.entries);
    expect(blocksOf(view, "t1").map((block) => `${block.body} ${block.state}`)).toEqual(["streamed ok", "digest ok"]);
  });

  test("turn_stopped closes the turn and expires its Ask; the late reply changes nothing", () => {
    const w = wire();
    w.init();
    const id = w.turn("go");
    w.event("response_chunk", "Working");
    w.event("tool_call", "", { name: "shell_exec", arguments: '{"command":"make"}', tool_call_id: "c1" });
    w.out({ approval_request: { id: 7, tool: "shell_exec", description: "Run make" } });
    w.in({ cancel_turn: true });
    w.out({ turn_stopped: { ok: true } });
    const stopped = replay(w.entries);
    expect(stopped.view.turns.byId.t1?.status).toBe("stopped");
    expect(stopped.view.asks.byId["approval:7"]).toMatchObject({ state: "expired", options: [{ id: "once" }, { id: "reject" }] });
    expect(blocksOf(stopped.view, "t1").map((block) => block.state)).toEqual(["ok", "stopped"]);
    expect(stopped.view.session.state).toBe("idle");

    w.ok(id, { response: "Stopped." });
    const after = replay(w.entries);
    expect(after.ops).toHaveLength(stopped.ops.length);
    expect(turnsOf(after.view)).toHaveLength(1);
  });

  // The real bridge (bridge_server.py): `cancel_turn` writes turn_stopped,
  // the turn's poll loop writes it again, and the reply is `ok: true` with
  // the stop marker as `response` and `cancelled: true`.
  test("the bridge's doubled turn_stopped and its cancelled reply leave one stopped turn", () => {
    const w = wire();
    w.init();
    const id = w.turn("go");
    w.event("response_chunk", "Working");
    w.in({ cancel_turn: true });
    w.out({ turn_stopped: { ok: true } });
    w.out({ turn_stopped: { ok: true } });
    w.ok(id, { ok: true, response: "(Generation stopped.)", cancelled: true });
    const { view } = replay(w.entries);
    expect(turnsOf(view).map((turn) => `${turn.id} ${turn.user} ${turn.status}`)).toEqual(["t1 go stopped"]);
    expect(blocksOf(view, "t1").map((block) => block.body)).toEqual(["Working"]);
    expect(view.session.state).toBe("idle");

    w.ok(w.turn("again", "t2"), { response: "fine" });
    const next = replay(w.entries).view;
    expect(turnsOf(next).map((turn) => `${turn.id} ${turn.user} ${turn.status}`)).toEqual(["t1 go stopped", "t2 again done"]);
  });

  test("a cancelled reply without turn_stopped closes the open turn as stopped", () => {
    const w = wire();
    w.init();
    const id = w.turn("go");
    w.event("response_chunk", "Working");
    w.ok(id, { response: "(Generation stopped.)", cancelled: true });
    const { view } = replay(w.entries);
    expect(turnsOf(view).map((turn) => turn.status)).toEqual(["stopped"]);
    expect(blocksOf(view, "t1").map((block) => block.body)).toEqual(["Working"]);
  });

  test("a turn stopped before it opened leaves no turn, whatever the reply says", () => {
    const w = wire();
    w.init();
    const id = w.request("send_message", { text: "never ran" });
    w.in({ cancel_turn: true });
    w.out({ turn_stopped: { ok: true } });
    w.out({ turn_stopped: { ok: true } });
    w.ok(id, { response: "(Generation stopped.)", cancelled: true });
    expect(turnsOf(replay(w.entries).view)).toEqual([]);
  });

  test("a dismissed question expires and its block stops", () => {
    const w = wire();
    w.init();
    w.turn("go");
    w.out({ ask_user_request: { id: 2, question: "Which model?\nPick one.", options: [] } });
    w.in({ ask_user_response: { id: 2, answer: null } });
    const { view } = replay(w.entries);
    expect(view.asks.byId["question:2"]).toMatchObject({ state: "expired", prompt: "Which model?\nPick one." });
    expect(blocksOf(view, "t1")[0]).toMatchObject({ kind: "ask", state: "stopped", summary: "Which model?" });
    expect(view.session.state).toBe("working");
  });

  test("a failure before the turn opened still shows the user line and the error", () => {
    const w = wire();
    w.init();
    w.fail(w.request("send_message", { text: "hello" }), { type: "SessionConflictError", message: "session changed elsewhere" });
    const { view } = replay(w.entries);
    expect(turnsOf(view)[0]).toMatchObject({ user: "hello", status: "failed" });
    expect(turnsOf(view)[0]?.blocks[0]).toMatchObject({ kind: "error", error: { kind: "model" }, summary: "session changed elsewhere" });
  });

  test("the second turn's usage does not count the first", () => {
    const w = wire();
    w.init();
    const cost = (turn: number, total: number, usd: number, usdTotal: number) =>
      w.envelope("cost", { model: "m", turn_tokens: turn, total_tokens: total, cost_usd_turn: usd, cost_usd_total: usdTotal, price_known: true, context_used_tokens: 50, context_limit_tokens: 200 });
    let id = w.turn("one", "t1");
    cost(100, 100, 0.01, 0.01);
    w.ok(id, { response: "a" });
    id = w.turn("two", "t2");
    cost(40, 140, 0.004, 0.014);
    cost(40, 140, 0, 0.014);
    cost(60, 200, 0.006, 0.02);
    w.ok(id, { response: "b" });
    const { view } = replay(w.entries);
    expect(view.turns.byId.t1?.usage).toEqual({ tokIn: 100, tokOut: 0, cost: 0.01 });
    expect(view.turns.byId.t2?.usage).toEqual({ tokIn: 100, tokOut: 0, cost: 0.01 });
    expect(view.session).toMatchObject({ ctxPct: 25, model: "m" });
  });

  test("the in/out split comes from the state replies when they count", () => {
    const w = wire();
    w.init({}, { usage: { summary: { prompt_tokens: 1000, completion_tokens: 50 } } });
    const id = w.turn("one");
    w.ok(id, { response: "a", state: { usage: { summary: { prompt_tokens: 1900, completion_tokens: 80 } } } });
    const { view } = replay(w.entries);
    expect(view.turns.byId.t1?.usage).toEqual({ tokIn: 900, tokOut: 30 });
  });
});

describe("session", () => {
  test("the snapshot carries the session and its earlier messages as closed turns", () => {
    const w = wire();
    const messages = [
      { role: "user", content: "first", metadata: { turn_id: "t1" } },
      { role: "assistant", content: "answer one" },
      { role: "tool", content: "ignored" },
      { role: "user", content: "second", metadata: {} },
      { role: "assistant", content: "answer two" },
    ];
    w.init({ interaction_mode: "plan", venue: "rccs" }, { messages });
    const { view, ops } = replay(w.entries);
    expect(ops.map((op) => op.op)).toEqual(["session.snapshot"]);
    expect(view.session).toEqual({ id: SID, project: "example", title: "fixture session", venue: "rccs", model: "fixture-model", mode: "plan", state: "idle", ctxPct: 0, detail: "limited" });
    expect(turnsOf(view).map((turn) => `${turn.id} ${turn.user} ${turn.status} ${turn.blocks.map((block) => block.body).join("|")}`)).toEqual([
      "t1 first done answer one",
      "history-2 second done answer two",
    ]);
  });

  test("nothing is emitted before the session is known", () => {
    const w = wire();
    w.turn("too early");
    w.event("response_chunk", "text");
    expect(replay(w.entries).ops).toEqual([]);
  });

  test("a second initialize for the same session keeps counting; a new session starts at 1", () => {
    const w = wire();
    w.init();
    w.turn("go");
    w.init();
    w.ok(w.request("load_session", { session_id: "other" }), { session: { id: "other", name: "other one" }, messages: [] });
    const { ops, state } = replay(w.entries);
    expect(ops.map((op) => `${op.sid} ${op.seq} ${op.op}`)).toEqual([
      `${SID} 1 session.snapshot`,
      `${SID} 2 turn.open`,
      `${SID} 3 session.patch`,
      `${SID} 4 session.snapshot`,
      "other 1 session.snapshot",
    ]);
    expect(state.order).toEqual([SID, "other"]);
    expect(state.sessions[SID]?.turns.order).toEqual([]);
  });

  // The reducer drops an op whose seq is not above the last it applied
  // (rules 1 and 3), so a session that is loaded again must keep counting.
  test("coming back to a session keeps counting, so its snapshot and later turns apply", () => {
    const w = wire();
    const load = (id: string, messages: Record<string, unknown>[] = []) =>
      w.ok(w.request("load_session", { session_id: id }), { session: { id, name: id }, messages });
    w.init();
    w.ok(w.turn("first in A"), { response: "one" });
    load("other");
    w.ok(w.turn("only in other", "o1"), { response: "two" });
    load(SID, [
      { role: "user", content: "first in A", metadata: { turn_id: "t1" } },
      { role: "assistant", content: "one" },
    ]);
    w.ok(w.turn("second in A", "t2"), { response: "three" });
    load("other");
    const { ops, state } = replay(w.entries);
    const seqs = (sid: string) => ops.filter((op) => op.sid === sid).map((op) => op.seq);
    for (const sid of [SID, "other"]) expect(seqs(sid)).toEqual(seqs(sid).map((_seq, index) => index + 1));
    const a = sessionView(state, SID) as SessionView;
    expect(a.stale).toBe(false);
    expect(turnsOf(a).map((turn) => `${turn.id} ${turn.user} ${turn.status}`)).toEqual(["t1 first in A done", "t2 second in A done"]);
    expect(blocksOf(a, "t2").map((block) => block.body)).toEqual(["three"]);
    expect(sessionView(state, "other")?.stale).toBe(false);
    expect(state.sessions.other?.turns.order).toEqual([]);
  });

  test("title, model and mode follow the wire", () => {
    const w = wire();
    w.init();
    w.out({ session_title: { session_id: SID, name: "fit residuals", auto: true } });
    w.out({ session_title: { session_id: "another", name: "not mine" } });
    w.ok(w.request("set_model", { model: "glm-5.3" }), { session: { id: SID, name: "fit residuals", model: "glm-5.3", interaction_mode: "autopilot" } });
    w.fail(w.request("set_model", { model: "nope" }), { type: "ModelNotFoundError", message: "no model nope" });
    const { view, ops } = replay(w.entries);
    expect(view.session).toMatchObject({ title: "fit residuals", model: "glm-5.3", mode: "autopilot", state: "idle" });
    expect(ops.map((op) => op.op)).toEqual(["session.snapshot", "session.patch", "session.patch"]);
  });
});

describe("sub-agents", () => {
  test("agent and child id maps are prototype-free at creation and after a snapshot reset", () => {
    const fresh = createProjection();
    const w = wire();
    w.init();
    const { projection: reset } = replay(w.entries);
    for (const projection of [fresh, reset]) {
      for (const map of [projection.children, projection.taskOfChild, projection.tasks]) {
        expect(Object.getPrototypeOf(map)).toBeNull();
      }
    }
  });

  const page = (events: Record<string, unknown>[], status = "running") => ({
    session: { id: "child-1", agent_id: "agent-1", task: "check the fit", status, parent_agent_id: "lead" },
    session_id: "child-1",
    events,
  });
  const row = (id: number, event_type: string, message = "", data: Record<string, unknown> = {}) => ({ id, event_type, message, data, timestamp: "2026-11-24T00:00:05.000Z" });

  test("a poll that re-reads a page adds nothing", () => {
    const w = wire();
    w.init();
    const first = [row(1, "session_start"), row(2, "tool_call", "", { name: "file_read", tool_call_id: "x1", arguments: '{"path":"a"}' })];
    w.ok(w.request("inspect_subagent", { session_id: "child-1" }), page(first));
    const once = replay(w.entries);
    w.ok(w.request("inspect_subagent", { session_id: "child-1" }), page(first));
    expect(replay(w.entries).ops).toHaveLength(once.ops.length);

    const more = [...first, row(3, "tool_result", "A", { name: "file_read", tool_call_id: "x1", result: "A" }), row(4, "response_done", "all good"), row(5, "session_end")];
    w.ok(w.request("inspect_subagent", { session_id: "child-1" }), page(more, "completed"));
    const { view } = replay(w.entries);
    const turns = turnsOf(view, "agent-1");
    expect(turns.map((turn) => `${turn.id} ${turn.user} ${turn.status}`)).toEqual(["child-1:t1 check the fit done"]);
    expect(turns[0]?.blocks.map((block) => `${block.kind} ${block.state}`)).toEqual(["tool ok", "text ok"]);
    expect(turns[0]?.startedAt).toBe(Date.parse("2026-11-24T00:00:05.000Z"));
  });

  test("a log read for an agent nobody announced makes its Task", () => {
    const w = wire();
    w.init();
    w.ok(w.request("inspect_subagent"), page([row(1, "session_start")]));
    const { view } = replay(w.entries);
    expect(view.tasks.byId["agent-1"]).toMatchObject({ kind: "agent", title: "check the fit", state: "running", steerable: false });
    expect(view.tasks.byId["agent-1"]?.parentId).toBeUndefined();
  });

  test("a follow-up is a second turn; a terminal error fails it with an error row", () => {
    const w = wire();
    w.init();
    const events = [
      row(1, "session_start"),
      row(2, "session_end"),
      row(3, "session_resume", "also check station 7"),
      row(4, "error", "Error executing file_read: missing", {}),
      row(5, "error", "model gave up: 429", { status: "failed", terminal_error: "model gave up: 429" }),
    ];
    w.ok(w.request("inspect_subagent"), page(events, "failed"));
    const { view } = replay(w.entries);
    const turns = turnsOf(view, "agent-1");
    expect(turns.map((turn) => `${turn.user} ${turn.status}`)).toEqual(["check the fit done", "also check station 7 failed"]);
    expect(turns[1]?.blocks.map((block) => `${block.kind} ${block.error?.kind}`)).toEqual(["error rate_limit"]);
    expect(view.session.state).toBe("idle");
  });

  test("a sub-agent's own spawn hangs under it; a result ends the Task where the wire says", () => {
    const w = wire();
    w.init();
    w.turn("go");
    w.event("agent_spawn", "Delegating to m: outer…", { agent_id: "agent-1", child_session_id: "child-1", task: "outer" });
    w.ok(w.request("inspect_subagent"), page([row(1, "session_start"), row(2, "agent_spawn", "", { agent_id: "agent-2", child_session_id: "child-2", task: "inner" })]));
    w.event("agent_result", "Background sub-agent agent-1 ended early.", { agent_id: "agent-1", status: "cancelled", duration_ms: 0 });
    w.event("agent_result", "boom", { agent_id: "agent-9", status: "error", error: "boom" });
    const { view } = replay(w.entries);
    expect(view.tasks.byId["agent-2"]).toMatchObject({ parentId: "agent-1", title: "inner", state: "running" });
    expect(view.tasks.byId["agent-1"]).toMatchObject({ state: "stopped", activity: "Background sub-agent agent-1 ended early." });
    expect(view.tasks.byId["agent-1"]?.parentId).toBeUndefined();
    expect(view.tasks.byId["agent-9"]).toMatchObject({ kind: "agent", state: "failed", activity: "boom" });
    expect(blocksOf(view, "t1").map((block) => `${block.kind} ${block.state}`)).toEqual(["task stopped"]);
  });

  test("a follow-up to a finished agent runs the same Task again", () => {
    const w = wire();
    w.init();
    w.turn("go");
    const spawn = { agent_id: "agent-1", child_session_id: "child-1", task: "outer" };
    w.event("agent_spawn", "", spawn);
    w.event("agent_result", "done", { agent_id: "agent-1", status: "completed", duration_ms: 500 });
    w.event("agent_spawn", "", { ...spawn, follow_up: true });
    const { view, projection } = replay(w.entries);
    expect(view.tasks.byId["agent-1"]?.state).toBe("running");
    expect(view.tasks.byId["agent-1"]?.endedAt).toBeUndefined();
    expect(blocksOf(view, "t1").map((block) => `${block.kind} ${block.state}`)).toEqual(["task running"]);
    expect(project(projection, { at: 1, dir: "out", line: { event: { type: "agent_spawn", message: "", data: {} } } })).toEqual([]);
  });

  test.each(["__proto__", "constructor"])("an agent result closes the task block for wire id %s", (agentId) => {
    const w = wire();
    w.init();
    w.turn("go");
    w.event("agent_spawn", "", { agent_id: agentId, child_session_id: "child-1", task: "outer" });
    w.event("agent_result", "done", { agent_id: agentId, status: "completed", duration_ms: 500 });
    const { view, projection } = replay(w.entries);
    expect(Object.hasOwn(projection.tasks, agentId)).toBe(true);
    expect(view.tasks.byId[agentId]).toMatchObject({ state: "done", activity: "done" });
    expect(blocksOf(view, "t1").map((block) => `${block.kind} ${block.state}`)).toEqual(["task ok"]);
  });

  test("a __proto__ child log keeps its task pairing and deduplicates polls", () => {
    const w = wire();
    w.init();
    w.turn("go");
    w.event("agent_spawn", "", { agent_id: "constructor", child_session_id: "__proto__", task: "outer" });
    const start = row(1, "session_start");
    const page = (events: Record<string, unknown>[], withAgent = true) => {
      const session = { id: "__proto__", task: "outer", status: "running", ...(withAgent ? { agent_id: "constructor" } : {}) };
      w.ok(w.request("inspect_subagent", { session_id: "__proto__" }), { session_id: "__proto__", session, events });
    };
    page([start]);
    const once = replay(w.entries);
    expect(Object.hasOwn(once.projection.children, "__proto__")).toBe(true);
    expect(Object.hasOwn(once.projection.taskOfChild, "__proto__")).toBe(true);
    expect(turnsOf(once.view, "constructor").map((turn) => turn.user)).toEqual(["outer"]);

    page([start]);
    const twice = replay(w.entries);
    expect(twice.ops).toHaveLength(once.ops.length);

    page([start, row(2, "response_done", "done")], false);
    const third = replay(w.entries);
    expect(blocksOf(third.view, "__proto__:t1").map((block) => block.body)).toEqual(["done"]);
  });
});
