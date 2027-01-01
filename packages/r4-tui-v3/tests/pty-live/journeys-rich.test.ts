/**
 * The rich fixture and the CLASSIC shell's behaviour on it (UI overhaul plan
 * 2026-11-24, lane UX-F1): the parity reference the shell rewrite is checked
 * against.
 *
 * Two tiers in one file:
 *
 * 1. Recordings (always on, no PTY): the fixture bridge is run with a frozen
 *    clock and its wire log must equal the committed
 *    fixture-bridge/recordings/*.jsonl, which the reducer lanes replay.
 *    Refresh them after a deliberate fixture change:
 *      R4_PTY_RECORD=1 bun test tests/pty-live/journeys-rich.test.ts
 *
 * 2. Journeys (R4_PTY_LIVE=1, like the rest of this tier): the real dev TUI
 *    in a PTY against the same fixture. They pin what the classic shell
 *    shows today. A journey names a classic quirk only where the plan keeps
 *    or replaces it on purpose; the four defects lane UX-Q1 removes (the
 *    raw-JSON request-op card, the doubled "done", the doubled ellipsis, the
 *    Research pane opening by itself) are deliberately not asserted.
 */

import { describe, it, expect } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { spawnTui, KEYS, type TuiProcess } from "./driver";
import { ASK_ANSWER, parseRecording, record, recordingPath, RECORDINGS, type WireEntry } from "./fixture-bridge/recordings/record";

type Json = Record<string, unknown>;

// ── tier 1: recordings ─────────────────────────────────────────────────────

const REWRITE = process.env.R4_PTY_RECORD === "1";
const RECORD_MS = 30_000;

/** Record `name` now; under R4_PTY_RECORD=1 the result becomes the committed file. */
async function freshRecording(name: string): Promise<string> {
  const text = await record(name);
  if (REWRITE) writeFileSync(recordingPath(name), text);
  return text;
}

function committed(name: string): WireEntry[] {
  return parseRecording(readFileSync(recordingPath(name), "utf8"));
}

const outLines = (entries: WireEntry[]): Json[] => entries.filter((entry) => entry.dir === "out").map((entry) => entry.line);

/** Legacy `{event}` lines of one type. */
function events(entries: WireEntry[], type: string): Json[] {
  return outLines(entries)
    .map((line) => line.event as Json | undefined)
    .filter((event): event is Json => event?.type === type);
}

/** Control envelopes `{type, payload}` of one type. */
function envelopes(entries: WireEntry[], type: string): Json[] {
  return outLines(entries)
    .filter((line) => line.type === type)
    .map((line) => line.payload as Json);
}

const dataOf = (event: Json): Json => event.data as Json;
const callIds = (rows: Json[]): string[] => rows.map((row) => String(row.tool_call_id));

/** The reply to the request that called `method`. */
function replyTo(entries: WireEntry[], method: string): Json {
  const request = entries.find((entry) => entry.dir === "in" && entry.line.method === method);
  const reply = outLines(entries).find((line) => line.id === request?.line.id);
  if (!reply) throw new Error(`no reply to ${method} in the recording`);
  return reply;
}

describe("fixture bridge recordings (frozen clock)", () => {
  for (const name of Object.keys(RECORDINGS)) {
    it(
      `${name}: the bridge writes the committed wire log`,
      async () => {
        const fresh = await freshRecording(name);
        expect(fresh).toBe(readFileSync(recordingPath(name), "utf8"));
      },
      RECORD_MS,
    );
  }

  it("fx rich: every tool call is closed once, by a result or a block, on both rails", () => {
    const rich = committed("fx-rich");
    const called = callIds(events(rich, "tool_call").map(dataOf));
    const closed = callIds([...events(rich, "tool_result"), ...events(rich, "tool_blocked")].map(dataOf));
    expect(called).toHaveLength(11);
    expect([...closed].sort()).toEqual([...called].sort());
    expect(callIds(envelopes(rich, "tool_call_start"))).toEqual(called);
    expect(callIds(envelopes(rich, "tool_call_end")).sort()).toEqual([...called].sort());
  });

  it("fx rich: the failed and the blocked call end in error; no result carries a duration", () => {
    const ends = envelopes(committed("fx-rich"), "tool_call_end");
    const failed = ends.filter((end) => end.status === "error").map((end) => end.name);
    expect(failed).toEqual(["web_fetch", "python_exec"]);
    // The real bridge sends no tool duration (agent.py emits none): a
    // renderer that shows one takes it from the line times.
    expect(ends.every((end) => end.duration_ms === null)).toBe(true);
  });

  it("fx rich: context, selection, thinking, the two asks, usage and the cited reply are all there", () => {
    const rich = committed("fx-rich");
    expect(dataOf(events(rich, "thinking")[0]!).kind).toBe("context_pack");
    expect(envelopes(rich, "tool_selection").map((record) => record.step_index)).toEqual([0, 1, 2, 3]);
    expect(envelopes(rich, "thinking_delta")).toHaveLength(2);
    expect(envelopes(rich, "thinking_done")).toHaveLength(1);
    expect(envelopes(rich, "approval_request")[0]!.tool).toBe("shell_exec");
    const asked = outLines(rich).find((line) => line.ask_user_request)?.ask_user_request as Json;
    expect(asked.options).toEqual([ASK_ANSWER, "3-D local"]);
    const lastCost = envelopes(rich, "cost").at(-1)!;
    expect(lastCost.total_tokens).toBe(45_150);
    expect(lastCost.cost_usd_total).toBe(0.0169);
    const result = replyTo(rich, "send_message").result as Json;
    expect(String(result.response)).toStartWith("RICH-TURN-DONE");
    expect(result.citations as Json[]).toHaveLength(1);
  });

  it("fx rich: the first tool selection comes before the model's first round", () => {
    const types = outLines(committed("fx-rich")).map((line) => (line.event as Json | undefined)?.type);
    expect(types.indexOf("tool_selection")).toBeGreaterThan(types.indexOf("turn_opened"));
    expect(types.indexOf("tool_selection")).toBeLessThan(types.indexOf("response_start"));
  });

  it("fx rich: the sub-agent's spawn, result and own session share one lineage", () => {
    const rich = committed("fx-rich");
    const spawn = dataOf(events(rich, "agent_spawn")[0]!);
    const done = dataOf(events(rich, "agent_result")[0]!);
    const child = (replyTo(rich, "inspect_subagent").result as Json).session as Json;
    for (const key of ["agent_id", "child_session_id", "parent_session_id", "parent_agent_id"]) expect(done[key]).toBe(spawn[key]);
    expect(done.status).toBe("completed");
    expect(spawn.parent_session_id).toBe("fx-frozen");
    expect([child.id, child.agent_id, child.parent_agent_id]).toEqual([spawn.child_session_id, spawn.agent_id, spawn.parent_agent_id]);
  });

  it("fx fail: a partial reply and one tool, then a typed rate-limit error (not a bridge exit)", () => {
    const fail = committed("fx-fail");
    expect(events(fail, "response_chunk")).toHaveLength(1);
    expect(events(fail, "tool_result")).toHaveLength(1);
    const reply = replyTo(fail, "send_message");
    const error = reply.error as Json;
    expect(reply.ok).toBe(false);
    expect(error.type).toBe("RateLimitError");
    expect(String(error.message)).toContain("429");
    expect(String(error.hint)).toStartWith("Rate limited");
    expect(outLines(fail).at(-1)).toBe(reply);
  });

  it("fx quota: the platform's own rate limit is another error type; the delay is only in its text", () => {
    const quota = committed("fx-quota");
    const reply = replyTo(quota, "send_message");
    const error = reply.error as Json;
    expect(reply.ok).toBe(false);
    expect(error.type).toBe("QuotaRefusedError");
    expect(error.hint).toBe((replyTo(committed("fx-fail"), "send_message").error as Json).hint);
    // The real reply (bridge_server._error_response) has no retry-after field.
    expect(Object.keys(error).sort()).toEqual(["hint", "message", "type"]);
    expect(String(error.message)).toContain("try again in 20s");
  });

  it("fx rich: args_summary is empty where the real summariser has no category key", () => {
    const starts = envelopes(committed("fx-rich"), "tool_call_start");
    const summary = (name: string) => starts.find((start) => start.name === name)!.args_summary;
    // tool_summaries reads `query`/`q` for *_search tools; these take `pattern`.
    expect([summary("grep_search"), summary("glob_search"), summary("async_agent_spawn")]).toEqual(["", "", ""]);
    expect(summary("file_read")).toBe("data/picks.csv");
    // The primary argument is still on the wire, in the legacy event's JSON string.
    const grep = events(committed("fx-rich"), "tool_call").map(dataOf).find((call) => call.name === "grep_search")!;
    expect(JSON.parse(String(grep.arguments))).toEqual({ pattern: "residual", path: "src" });
  });

  it("fx rich: the background spawn is the async shape, and its tool result is the hand-off sentence", () => {
    const rich = committed("fx-rich");
    const spawn = events(rich, "agent_spawn")[0]!;
    expect(spawn.message).toBe("Background delegation to fixture-fast: check the fit residuals…");
    expect(dataOf(spawn).async).toBe(true);
    expect(dataOf(spawn).execution_kind).toBe("async");
    expect(Object.keys(dataOf(spawn)).slice(-3)).toEqual(["declared_tools", "async", "model"]);
    const result = events(rich, "tool_result").map(dataOf).find((row) => row.name === "async_agent_spawn")!;
    expect(String(result.result)).toStartWith("Background agent fxagent00001 started on the task.");
  });

  it(
    "a recording script that throws does not leave its bridge running",
    async () => {
      let exited: Promise<number> | undefined;
      const failing = record("fx-throw", async (c) => {
        await c.request("initialize");
        exited = c.exited;
        throw new Error("script stopped early");
      });
      await expect(failing).rejects.toThrow("script stopped early");
      const gone = await Promise.race([exited!.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000))]);
      expect(gone).toBe(true);
    },
    RECORD_MS,
  );

  it("fx work: four roles run one iteration, one of them fails, and the run says so", () => {
    const work = committed("fx-work");
    const team = ((replyTo(work, "teamup.list").result as Json).sessions as Json[])[0]!;
    expect(team.roles).toEqual(["pm", "se", "pg", "cd"]);
    const lines = outLines(work).map((line) => line.team_event as Json | undefined).filter((line): line is Json => Boolean(line));
    const kinds = lines.map((line) => line.kind);
    expect(kinds[0]).toBe("iteration_started");
    expect(kinds.slice(-2)).toEqual(["iteration_complete", "run_finished"]);
    expect(lines.filter((line) => line.kind === "agent_message").map((line) => line.role)).toEqual(["pm", "se", "pg"]);
    expect(lines.at(-1)!.errors).toEqual([{ role: "cd", error: "lint timed out after 60s" }]);
  });

  it("fx work: the four-step workflow moves one step per read, then completes", () => {
    const work = committed("fx-work");
    const reads = work.filter((entry) => entry.dir === "in" && entry.line.method === "workflow.detail").map((entry) => entry.line.id);
    const executions = reads.map((id) => (outLines(work).find((line) => line.id === id)!.result as Json).execution as Json);
    const succeeded = executions.map((run) => (run.steps as Json[]).filter((step) => step.status === "succeeded").length);
    expect(succeeded).toEqual([0, 1, 2, 3, 4]);
    expect(executions.map((run) => run.status)).toEqual(["running", "running", "running", "running", "completed"]);
    const definition = replyTo(work, "workflow.package").result as Json;
    expect((definition.steps as Json[]).map((step) => step.name)).toEqual(["pick", "fit", "review", "report"]);
  });
});

// ── tier 2: journeys on the classic shell ──────────────────────────────────

const RUN = process.env.R4_PTY_LIVE === "1";
const suite = RUN ? describe : describe.skip;
const JOURNEY_MS = 90_000;
const CTRL_O = "\x0f";
const TAB = "\t";

interface JourneyOptions {
  rows?: number;
  cols?: number;
}

async function boot(opts: JourneyOptions): Promise<TuiProcess> {
  const tui = await spawnTui({ fixture: true, rows: opts.rows, cols: opts.cols, extraEnv: { R4_PTY_FIXTURE_RICH: "1" } });
  const first = await tui.waitFor("esc to skip", 20_000);
  if (first.includes("esc to skip")) tui.send(KEYS.esc);
  await tui.waitFor("F12 help", 20_000);
  await tui.waitFor("workspace ready", 20_000);
  return tui;
}

/** Wait for `text`; fail with the frame when it never shows. */
async function expectScreen(tui: TuiProcess, text: string, timeoutMs = 15_000): Promise<string> {
  const frame = await tui.waitFor(text, timeoutMs);
  if (!frame.includes(text)) throw new Error(`"${text}" never rendered; last frame:\n${frame}`);
  return frame;
}

/** Poll until `text` is gone; fail with the frame when it stays. */
async function expectGone(tui: TuiProcess, text: string, timeoutMs = 10_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let frame = tui.screen.dump();
  while (frame.includes(text) && Date.now() < deadline) {
    await tui.pump(120);
    frame = tui.screen.dump();
  }
  if (frame.includes(text)) throw new Error(`"${text}" still rendered; last frame:\n${frame}`);
  return frame;
}

/** Every text is on the frame; the failure names the missing one. */
function expectAll(frame: string, texts: string[]): void {
  for (const text of texts) {
    if (!frame.includes(text)) throw new Error(`"${text}" is not on the frame:\n${frame}`);
  }
}

/** `before` is drawn above `after`. */
function expectAbove(frame: string, before: string, after: string): void {
  expectAll(frame, [before, after]);
  if (frame.indexOf(before) > frame.indexOf(after)) throw new Error(`"${before}" is below "${after}":\n${frame}`);
}

/** Type a prompt, wait for the echo (the slash bar drops the "/"), press Enter. */
async function submit(tui: TuiProcess, text: string): Promise<void> {
  tui.send(text);
  await expectScreen(tui, text.replace(/^\//, ""), 5_000);
  await tui.pump(150);
  tui.send(KEYS.enter);
}

/** Send keys one at a time, letting each land. */
async function press(tui: TuiProcess, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    tui.send(key);
    await tui.pump(300);
  }
}

/** `fx rich` up to its approval card. */
async function richToApproval(tui: TuiProcess): Promise<string> {
  await submit(tui, "fx rich");
  await expectScreen(tui, "Tool approval required");
  const card = await expectScreen(tui, "python src/fit.py --station all");
  // A person reads the card first: a key in its first 600 ms is not an
  // answer (lib/card-guard, UX review 2026-12-30 D1).
  await tui.pump(750);
  return card;
}

/** Answer the approval and the question, wait for the reply's last block. */
async function finishRich(tui: TuiProcess, approval: string, answer: string): Promise<string> {
  tui.send(approval);
  await expectScreen(tui, "Which velocity model?");
  await tui.pump(400);
  tui.send(answer);
  await expectScreen(tui, "RICH-TURN-DONE", 20_000);
  return expectScreen(tui, "ak135 travel-time tables");
}

async function journey(name: string, opts: JourneyOptions, steps: (tui: TuiProcess) => Promise<void>): Promise<void> {
  const tui = await boot(opts);
  try {
    await steps(tui);
  } finally {
    await tui.snap(`journey-rich-${name}`);
    await tui.kill();
  }
}

/** Rows of the conversation on a short terminal: between the tab strip
 * (row 0) and the first fixed row under the transcript (the cost row when
 * a turn left one, else the key-hint row). */
function transcriptRows(frame: string): number {
  const rows = frame.split("\n");
  const bottom = rows.findIndex((row) => row.includes("% ctx)") || row.includes("F12 help"));
  return bottom - 1;
}

suite("pty journeys: the rich fixture on the classic shell", () => {
  it(
    "fx rich: notices, the approval card, the question card, then a cited markdown reply",
    () =>
      journey("turn", {}, async (tui) => {
        const card = await richToApproval(tui);
        expectAll(card, [
          "$       python src/fit.py --station all",
          "[n] Reject with feedback",
          "awaiting approval: shell_exec",
          // Classic prints these as separate notice cells, not in the turn.
          "31 of 125 tools available this turn · skills: code, residual-report",
          "Tool web_fetch blocked by policy",
        ]);
        tui.send("y");
        const question = await expectScreen(tui, "R4 needs your input");
        expectAll(question, ["Which velocity model?", "1. 1-D ak135", "2. 3-D local", "Esc cancel"]);
        await tui.pump(400);
        tui.send(KEYS.enter);
        await expectScreen(tui, "RICH-TURN-DONE", 20_000);
        const done = await expectScreen(tui, "ak135 travel-time tables");
        expectAll(done, [
          "cited 1",
          "│ station │ rms (s) │",
          "│ ST02    │ 0.24    │",
          "Citations:",
          // Classic leaves heading and bold markup in the text.
          "## Residual fit",
          "**39 stations**",
          // Usage sits on a chip under the transcript, not on the turn.
          "12.6k (10% ctx) · $0.0049 · tools ~18.9k",
          "agents 0/2",
          "Message R4…",
        ]);
        expect(done).not.toContain("Tool approval required");
      }),
    JOURNEY_MS,
  );

  it(
    "fx rich, verbose (Ctrl+O): one row per tool call, each round's text above its tools",
    () =>
      journey("verbose", { rows: 200 }, async (tui) => {
        tui.send(CTRL_O);
        await expectScreen(tui, "verbose transcript on");
        await richToApproval(tui);
        const done = await finishRich(tui, "y", "2");
        expectAll(done, [
          "Retrieved 3 passages (sufficient)",
          "skill on: residual-report (residuals)",
          "wire ~18906 tok · 125 schemas in the request · 31 callable",
          // Classic counts the lines of the 200-character preview: 17 of the 40.
          "Read picks.csv (17 lines)",
          "Read stations.csv (3 lines)",
          "Found 2 matches for residual",
          "Listed fit_out (2 lines)",
          "Found 3 matches for **/*.py",
          "web_fetch blocked",
          "Ran Python (Error executing python_exec: timeout after 120s)",
          "Ran python src/fit.py --station all → 2 lines",
          "ask_user → 3-D local",
          "async_agent_spawn →",
          "file_write → Wrote fit_out/report.md (3 lines)",
          "1 file modified",
        ]);
        // Classic pins a round's tool rows under that round's text.
        expectAbove(done, "I will read the picks, then fit per station.", "Read picks.csv (17 lines)");
        expectAbove(done, "The reads are in. Fetching the reference model.", "Ran python src/fit.py --station all → 2 lines");
        expectAbove(done, "A reviewer checks the residuals", "file_write → Wrote fit_out/report.md (3 lines)");
      }),
    JOURNEY_MS,
  );

  it(
    "fx rich: a rejected approval is named as the user's, a dismissed question does not end the turn",
    () =>
      journey("reject", {}, async (tui) => {
        await richToApproval(tui);
        tui.send("r");
        await expectScreen(tui, "Tool shell_exec rejected by you");
        await expectScreen(tui, "Which velocity model?");
        await tui.pump(400);
        tui.send(KEYS.esc);
        await tui.pump(250);
        await expectScreen(tui, "RICH-TURN-DONE", 20_000);
        const done = await expectScreen(tui, "ak135 travel-time tables");
        expect(done).not.toContain("R4 needs your input");
      }),
    JOURNEY_MS,
  );

  it(
    "fx fail: the partial reply stays, the error and its hint follow, the composer works again",
    () =>
      journey("fail", {}, async (tui) => {
        await submit(tui, "fx fail");
        const failed = await expectScreen(tui, "✗ turn failed (1 action)");
        expectAll(failed, [
          "Looking at the picks first.",
          // The header says "✗ rate limited", the tail "✗ turn failed", and
          // the next step is the console's own (UX review 2026-12-30,
          // tui-classic-rubric-16; it was "chat down", "✓ done" and the
          // server's "check /quota first (owner-scoped gauge)").
          "[Chat unavailable] Rate limit exceeded",
          "✗ rate limited",
          "→ Too many requests. Wait and send again",
          "✗ turn failed (1 action)",
        ]);
        expect(failed).not.toContain("✓ done");
        expectAbove(failed, "Looking at the picks first.", "[Chat unavailable]");
        await expectScreen(tui, "Message R4…");
        await submit(tui, "hello after the failure");
        await expectScreen(tui, "FIXTURE-REPLY (prior turns: 1)");
      }),
    JOURNEY_MS,
  );

  it(
    "fx quota: the platform's rate limit reads like the provider's; its wait is in the sentence only",
    () =>
      journey("quota", {}, async (tui) => {
        await submit(tui, "fx quota");
        const failed = await expectScreen(tui, "try again in 20s");
        expectAll(failed, [
          "Looking at the picks first.",
          // Classic gives a quota refusal the same wording as a model 429.
          "[Chat unavailable] Request rate limit reached (60 requests/minute for user alice)",
          "→ Too many requests. Wait and send again",
        ]);
        await expectScreen(tui, "Message R4…");
      }),
    JOURNEY_MS,
  );

  it(
    "fx rich: the sub-agent is a Work-pane row; its detail and its read-only session show the lineage",
    () =>
      journey("lineage", { rows: 50 }, async (tui) => {
        await richToApproval(tui);
        await finishRich(tui, "y", KEYS.enter);
        await submit(tui, "/work");
        const pane = await expectScreen(tui, "agents (2)");
        // Classic names the row by the first 32 characters of the spawn
        // line (here the background spawn's "Background delegation to
        // fixture-fast: …"), not by a role or the model.
        expectAll(pane, ["companion · completed", "Background delegation to fixture · completed"]);
        await press(tui, TAB, KEYS.down, KEYS.enter);
        const detail = await expectScreen(tui, "agent — Esc closes");
        expectAll(detail, ["state    · completed", "task     · check the fit residuals", "[o] open session (read-only)"]);
        tui.send("o");
        const session = await expectScreen(tui, "subagent · read-only · fx-child-0001");
        await expectScreen(tui, "#5 session_end · Subagent completed");
        expectAll(session, ["child · fx-child-0001 · agent · fxagent00001", "check the fit residuals"]);
        expectAll(tui.screen.dump(), ["residuals look gaussian", "#2 tool_call file_read", "#3 tool_result file_read"]);
      }),
    JOURNEY_MS,
  );

  it(
    "team-up: a run streams into chat notices and the Work pane; the team detail lists the four roles",
    () =>
      journey("team", { rows: 50 }, async (tui) => {
        await submit(tui, "/teamup run fxteam-0001");
        await expectScreen(tui, "iteration 1 STARTED");
        const done = await expectScreen(tui, "conclusion (iteration 1)");
        expectAll(done, [
          "teams (1)",
          "fx-residual-team",
          "pm: Plan: fit per station, then review the residuals.",
          "pg: The per-station fit is in src/fit.py.",
        ]);
        await expectScreen(tui, "cd error");
        // Work pane: the first row is the job, the team is the next one.
        await press(tui, TAB, KEYS.down, KEYS.enter);
        const detail = await expectScreen(tui, "teamup session — Esc closes");
        await expectScreen(tui, "cd · error");
        expectAll(tui.screen.dump(), ["pm · idle", "se · idle", "pg · idle", "last error: lint timed out after 60s", "iter 1/3"]);
        expect(detail).toContain("fx-residual-team");
        tui.send(KEYS.enter);
        const role = await expectScreen(tui, "final answer — pm");
        expectAll(role, ["prompt — pm (default role prompt)", "You are the PM of fx-residual-team."]);
        await expectScreen(tui, "file_read");
      }),
    JOURNEY_MS,
  );

  it(
    "workflow: the four-step run opens as a DAG overlay and its steps move forward",
    () =>
      journey("workflow", { rows: 50 }, async (tui) => {
        await submit(tui, "/workflow graph fxwf-run-0004");
        await expectScreen(tui, "workflow execution — Esc closes");
        const open = await expectScreen(tui, "graph (4 steps");
        expectAll(open, ["fx-residuals", "pick ]", "fit ]", "review ]", "report ]", "report · pending"]);
        await expectScreen(tui, "pick · succeeded", 30_000);
        tui.send(KEYS.esc);
        await tui.pump(250);
        await expectGone(tui, "workflow execution — Esc closes");
      }),
    JOURNEY_MS,
  );

  it(
    "80x24: both cards stay answerable, and the conversation has most of the screen",
    () =>
      journey("80x24", { rows: 24, cols: 80 }, async (tui) => {
        const card = await richToApproval(tui);
        expectAll(card, ["$       python src/fit.py --station all", "[y] Allow once", "[r/Esc] Reject"]);
        tui.send("y");
        const question = await expectScreen(tui, "Which velocity model?");
        expectAll(question, ["1. 1-D ak135", "2. 3-D local"]);
        await tui.pump(400);
        tui.send(KEYS.enter);
        // The reply is taller than the transcript here: only its tail shows.
        const done = await expectScreen(tui, "ak135 travel-time tables", 20_000);
        // UX review 2026-12-30 (tui-classic-rubric-28): a short terminal has
        // no title, padding or blank rows, a one-row message box, and no
        // "Thought:" row after the turn; the conversation had about 9 of
        // the 24 rows and has 18 or more now.
        expect(done).not.toContain("Chat with R4");
        expect(done).not.toContain("Thought:");
        expect(transcriptRows(done)).toBeGreaterThanOrEqual(18);
      }),
    JOURNEY_MS,
  );
});
