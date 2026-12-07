/**
 * The view states of the mockups in plan sections 2.3 and 2.4, built through
 * the reducer: every fixture is a log of ops, so a golden file shows what a
 * client really folds. The clock is frozen per fixture (`ui.now`).
 */

import { type Session, type SessionView, applyOps, emptyViewState, sessionView } from "../../src/view";
import type { ThreadUi } from "../../src/render";

export const SID = "s1";
/** 2026-11-24 11:14:00 UTC. */
export const T0 = Date.UTC(2026, 10, 24, 11, 14, 0);

type Fields = Record<string, unknown>;

export interface Fixture {
  view: SessionView;
  ui: ThreadUi;
}

/** A log of ops with explicit times (ms after T0). */
export class Log {
  private readonly ops: Fields[] = [];
  private seq = 0;

  constructor(session: Partial<Session> = {}) {
    const row: Session = {
      id: SID,
      project: "example",
      title: "fit residuals",
      venue: "rccs",
      model: "glm-5.3",
      mode: "chat",
      state: "idle",
      ctxPct: 0,
      detail: "full",
      ...session,
    };
    this.op(0, "session.snapshot", { session: row, turns: [], tasks: [], asks: [], artifacts: [] });
  }

  op(ms: number, name: string, fields: Fields = {}): this {
    this.seq += 1;
    this.ops.push({ v: 1, sid: SID, seq: this.seq, at: T0 + ms, op: name, ...fields });
    return this;
  }

  turn(ms: number, id: string, user: string, extra: Fields = {}): this {
    return this.op(ms, "turn.open", { turn: { id, user, ...extra } });
  }

  endTurn(ms: number, turnId: string, status: string, usage?: Fields): this {
    return this.op(ms, "turn.close", { turnId, status, usage });
  }

  /** A block that opens at `ms`; `turnId` is the part of the id before `/`. */
  add(ms: number, id: string, kind: string, fields: Fields = {}): this {
    return this.op(ms, "block.add", { block: { id, turnId: id.split("/")[0], kind, ...fields } });
  }

  close(ms: number, blockId: string, state = "ok", patch?: Fields): this {
    return this.op(ms, "block.close", { blockId, state, patch });
  }

  /** A block that opens and closes: `[from, to]` ms. */
  done(span: [number, number], id: string, kind: string, fields: Fields = {}, state = "ok"): this {
    return this.add(span[0], id, kind, fields).close(span[1], id, state);
  }

  tool(span: [number, number], id: string, name: string, primaryArg: string, resultSize?: string, state = "ok"): this {
    return this.done(span, id, "tool", { tool: { name, primaryArg, resultSize } }, state);
  }

  task(ms: number, task: Fields): this {
    return this.op(ms, "task.upsert", { task: { steerable: false, ...task } });
  }

  view(): SessionView {
    return sessionView(applyOps(emptyViewState(), this.ops), SID) as SessionView;
  }
}

const CONTEXT = "3 passages · skills code, residual-report · 31/125 tools";
const THOUGHT = [
  "The user wants a fit of the residuals. First I need the pick files.",
  "Then a linear fit per station, and a table of the parameters.",
].join("\n");

// ── [80-A] idle, new session ────────────────────────────────────────────────

export function idleNew(): Fixture {
  const view = new Log({ title: "" }).view();
  const now = T0 + 60_000;
  return {
    view,
    ui: {
      now,
      recent: [
        { title: "fit residuals", state: "done", detail: "6.7s · 5 tools", at: now - 2 * 3_600_000 },
        { title: "night-session compare", state: "waiting", detail: "loop 3/10, sleeping until 02:00" },
        { title: "yield eval", state: "failed", detail: "failed: model timeout", at: now - 4 * 86_400_000 },
      ],
    },
  };
}

/** The rows of the branded idle goldens: room for the art, the tagline, the
 * welcome, the `/tour` hint and three recent sessions. */
export const BRAND_HEIGHT = 30;

/** [80-A] with the R4 logo (shell2 parity, 2026-12-04): what shell2 draws. */
export function idleNewBrand(ui: ThreadUi = {}): Fixture {
  const base = idleNew();
  return { view: base.view, ui: { ...base.ui, brand: { version: "0.3.0" }, height: BRAND_HEIGHT, ...ui } };
}

// ── [120-A] idle, after a finished turn ─────────────────────────────────────

const ANSWER = [
  "## Fit result",
  "The linear fit gives **rms = 0.213 s** over 40 picks [S1]. See `fit_out/report.md` and the [ak135 model](https://example.org/ak135).",
  "",
  "| param | value |",
  "|---|---|",
  "| slope | 0.37 |",
  "| intercept | 12.0 |",
  "",
  "```python",
  "import numpy as np",
  "slope, icpt = np.polyfit(x, t, 1)",
  "residuals = t - (slope * x + icpt)  # one residual per pick, in seconds, kept for the histogram and the per-station report",
  "```",
  "- residuals look gaussian",
  "- no station is more than 3 sigma away from the fit, so no pick was removed before the second pass",
].join("\n");

export function finished(ui: ThreadUi = {}): Fixture {
  const log = new Log({ ctxPct: 18 })
    .turn(0, "t1", "fit the residuals", { attachments: ["picks.csv"] })
    .done([100, 100], "t1/ctx", "context", { summary: CONTEXT, body: "passage 1: picks.md §2\npassage 2: ak135.md\nttft 0.4s" })
    .done([200, 1100], "t1/think", "thinking", { body: THOUGHT })
    .tool([1200, 1400], "t1/ls", "list_files", "data/", "2 entries")
    .tool([1400, 2300], "t1/read1", "read_file", "data/picks.csv", "40 lines")
    .tool([2300, 2700], "t1/read2", "read_file", "data/stations.csv", "12 lines")
    .tool([2700, 3500], "t1/fit", "shell_exec", "python fit.py --input data/picks.csv", "exit 0")
    .tool([3500, 3900], "t1/edit", "write_file", "fit_out/report.md", "+12 −3")
    .add(3900, "t1/miss", "tool", { tool: { name: "read_file", primaryArg: "data/missing.csv" }, body: "path: data/missing.csv\nFileNotFoundError: data/missing.csv" })
    .close(4000, "t1/miss", "failed", { summary: "file not found" })
    .task(4000, { id: "k-rev", kind: "agent", title: "reviewer", state: "running", activity: "check the fit residuals", startedAt: T0 + 4000 })
    .add(4000, "t1/rev", "task", { ref: { taskId: "k-rev" } })
    .turn(4100, "kt1", "", { taskId: "k-rev" })
    .tool([4200, 4900], "kt1/read", "read_file", "fit_out/report.md", "15 lines")
    .done([4900, 6000], "kt1/text", "text", { body: "No outliers above 3 sigma." })
    .endTurn(6100, "kt1", "done")
    .task(6100, { id: "k-rev", state: "done", endedAt: T0 + 6100 })
    .close(6100, "t1/rev", "ok", { summary: '3 tools — "no outliers above 3 sigma"' })
    .done([6100, 6600], "t1/text", "text", { body: ANSWER })
    .op(6600, "artifact.add", { artifact: { id: "f1", kind: "figure", title: "fit_out/residuals.png", ref: "fit_out/residuals.png" } })
    .done([6600, 6600], "t1/fig", "artifact", { ref: { artifactId: "f1" } })
    .endTurn(6700, "t1", "done", { tokIn: 21_400, tokOut: 1_600, cost: 0.012, cited: 1 });
  return { view: log.view(), ui: { now: T0 + 30_000, ...ui } };
}

// ── [80-B] streaming turn with thinking and two tool calls ──────────────────

function streamingLog(): Log {
  return new Log({ state: "working", ctxPct: 9 })
    .turn(0, "t1", "fit the residuals")
    .done([100, 100], "t1/ctx", "context", { summary: CONTEXT })
    .done([200, 1100], "t1/think", "thinking", { body: THOUGHT })
    .done([1100, 1500], "t1/text", "text", { body: "I will look at the data files first." })
    .tool([1500, 1700], "t1/ls", "list_files", "data/", "2 entries")
    .add(4000, "t1/read", "tool", { tool: { name: "read_file", primaryArg: "data/picks.csv" } });
}

export function streaming(): Fixture {
  return {
    view: streamingLog().view(),
    ui: { now: T0 + 7000, liveTokens: 4100, queued: ["also plot the histogram"] },
  };
}

/** The tail block is the thought, still running. */
export function streamingThinking(): Fixture {
  const view = new Log({ state: "working", ctxPct: 4 })
    .turn(0, "t1", "fit the residuals")
    .done([100, 100], "t1/ctx", "context", { summary: CONTEXT })
    .add(200, "t1/think", "thinking", { body: THOUGHT })
    .view();
  return { view, ui: { now: T0 + 4200 } };
}

// ── [80-C] approval ─────────────────────────────────────────────────────────

const COMMAND = "python fit.py --input data/picks.csv";

function approvalLog(): Log {
  return new Log({ state: "needs_you", ctxPct: 11 })
    .turn(0, "t1", "fit the residuals")
    .tool([200, 1100], "t1/read", "read_file", "data/picks.csv", "40 lines")
    .done([1100, 1900], "t1/text", "text", { body: "The file has 40 P picks. Now I run the fit." })
    .add(2000, "t1/fit", "tool", { state: "waiting", tool: { name: "shell_exec", primaryArg: COMMAND }, ref: { askId: "a1" } })
    .op(2000, "ask.open", {
      ask: {
        id: "a1",
        kind: "approval",
        blockId: "t1/fit",
        prompt: "Run this command?",
        preview: `$ ${COMMAND}`,
        reason: "cwd ~/proj/example · sandbox off · asked because: shell commands ask in chat",
        options: [
          { id: "once", label: "Yes, once" },
          { id: "always", label: "Yes, always for shell_exec this session" },
          { id: "no", label: "No, tell R4 what to do instead" },
        ],
        allowNote: true,
      },
    });
}

export function approval(ui: ThreadUi = {}): Fixture {
  return { view: approvalLog().view(), ui: { now: T0 + 14_000, ...ui } };
}

/** After `1`: the card closes and the block is one row. */
export function approved(): Fixture {
  const view = approvalLog()
    .op(15_000, "ask.resolve", { askId: "a1", answer: "once" })
    .op(15_000, "block.patch", { blockId: "t1/fit", patch: { state: "running", summary: "approved once" } })
    .close(15_800, "t1/fit", "ok")
    .done([15_800, 16_400], "t1/done", "text", { body: "The fit ran: rms = 0.213 s." })
    .endTurn(16_500, "t1", "done", { tokIn: 5_200, tokOut: 300 })
    .op(16_500, "session.patch", { patch: { state: "idle" } })
    .view();
  return { view, ui: { now: T0 + 20_000 } };
}

export function rejected(): Fixture {
  const view = approvalLog()
    .op(15_000, "ask.resolve", { askId: "a1", answer: "no", note: "use venv" })
    .close(15_000, "t1/fit", "failed")
    .endTurn(15_100, "t1", "stopped")
    .op(15_100, "session.patch", { patch: { state: "idle" } })
    .view();
  return { view, ui: { now: T0 + 20_000 } };
}

// ── [80-D] background work with children ────────────────────────────────────

const MIN = 60_000;

export function background(ui: ThreadUi = {}): Fixture {
  const at = (ms: number) => T0 + ms;
  const log = new Log({ state: "needs_you", mode: "autopilot", ctxPct: 22 })
    .turn(0, "t1", '/teamup run paper-review "check the fit section"')
    .task(0, { id: "team", kind: "teamup", title: "paper-review", state: "running", progress: { n: 1, m: 4 }, startedAt: at(0) })
    .add(0, "t1/team", "task", { ref: { taskId: "team" } })
    .task(0, { id: "lit", parentId: "team", kind: "role", title: "literature", state: "done", activity: '9 tools — "3 prior fits, same ak135 model"', startedAt: at(0), endedAt: at(100_000) })
    .task(14_000, { id: "exp", parentId: "team", kind: "role", title: "experiment", state: "running", activity: "job 468124 on rccs ng-dgx-m3 · array 3/8", startedAt: at(14_000) })
    .task(62_000, { id: "job", parentId: "exp", kind: "job", title: "468124", state: "running", activity: "rccs ng-dgx-m3 · array 3/8", startedAt: at(62_000), external: { jobId: "468124", venue: "rccs", partition: "ng-dgx-m3" } })
    .task(171_000, { id: "rev", parentId: "team", kind: "role", title: "reviewer", state: "waiting", activity: "wants to write results/fit.md", startedAt: at(171_000), askId: "a2" })
    .task(0, { id: "wri", parentId: "team", kind: "role", title: "writer", state: "queued", activity: "waiting on experiment, reviewer" })
    .op(171_000, "ask.open", {
      ask: {
        id: "a2",
        kind: "approval",
        taskId: "rev",
        prompt: "write_file results/fit.md",
        preview: "+ # Fit section review\n+ The fit of section 3 holds: rms = 0.213 s over 40 picks.",
        reason: "asked because: file writes ask for a role without write scope",
        options: [
          { id: "once", label: "Yes, once" },
          { id: "no", label: "No" },
        ],
        allowNote: true,
      },
    })
    .turn(14_000, "et1", "run the fit on the full array", { taskId: "exp" })
    .tool([15_000, 16_000], "et1/write", "write_file", "fit_array.sh", "+18 −0")
    .add(60_000, "et1/sbatch", "tool", { tool: { name: "shell_exec", primaryArg: "sbatch fit_array.sh" } });
  return { view: log.view(), ui: { now: T0 + 3 * MIN + 12_000, ...ui } };
}

// ── [80-E] error ────────────────────────────────────────────────────────────

function errorLog(): Log {
  return new Log({ state: "error", ctxPct: 9 })
    .turn(0, "t1", "summarise the three papers")
    .done([100, 100], "t1/ctx", "context", { summary: "5 passages · skills literature · 28/125 tools" })
    .add(200, "t1/text", "text", { body: "Starting the analysis." })
    .add(300, "t1/py", "tool", { tool: { name: "python_exec", primaryArg: "fit3d.py" }, body: "Traceback (most recent call last):\nTimeoutError" })
    .close(900, "t1/py", "failed", { summary: "timeout after 120s" })
    .add(900, "t1/web", "tool", { tool: { name: "web_fetch", primaryArg: "example.org/model" }, body: "policy: web tools are off for this project\nchange it: /settings web" })
    .close(900, "t1/web", "blocked", { summary: "web access is off" });
}

export function failedTurn(): Fixture {
  const view = errorLog()
    .done([1000, 1000], "t1/err", "error", { summary: "model rate-limited (429)", error: { kind: "rate_limit", retryAfterS: 20 }, body: "HTTP 429 from the model gateway\nrequest id req_8f2c" }, "failed")
    .endTurn(1300, "t1", "failed", { tokIn: 1_100, tokOut: 100 })
    .view();
  return { view, ui: { now: T0 + 4000 } };
}

/** Only a real bridge exit may say the bridge failed. */
export function bridgeExit(): Fixture {
  const view = errorLog()
    .done([1000, 1000], "t1/err", "error", { summary: "R4 bridge exited (code 1)", error: { kind: "bridge_exit" } }, "failed")
    .endTurn(1300, "t1", "failed")
    .view();
  return { view, ui: { now: T0 + 4000, exceptions: ["✗ bridge down"], keys: [] } };
}

// ── a remote session with limited detail ────────────────────────────────────

export function limited(): Fixture {
  const view = new Log({ detail: "limited", venue: "rccs-remote", ctxPct: 6 })
    .turn(0, "t1", "fit the residuals")
    .done([100, 100], "t1/ctx", "context", { summary: CONTEXT })
    .done([200, 1100], "t1/think", "thinking", { body: THOUGHT })
    .tool([1200, 1400], "t1/ls", "list_files", "data/", "2 entries")
    .done([1400, 2000], "t1/text", "text", { body: "Two files: picks.csv and stations.csv." })
    .endTurn(2100, "t1", "done")
    .view();
  return { view, ui: { now: T0 + 5000 } };
}

/** The fixtures that have a golden file, by file stem. */
export const GOLDEN: Record<string, () => Fixture> = {
  "idle-new": idleNew,
  "idle-finished": finished,
  "idle-finished-detail": () => finished({ detail: true, expand: { "t1/rev": 1 } }),
  streaming,
  "streaming-thinking": streamingThinking,
  approval,
  "approval-typing": () => approval({ input: "also plot the hist" }),
  "approval-approved": approved,
  "approval-rejected": rejected,
  background,
  "background-answering": () => background({ answering: "a2" }),
  "background-child": () => background({ taskId: "exp" }),
  "background-ascii": () => background({ ascii: true }),
  error: failedTurn,
  "error-bridge-exit": bridgeExit,
  "error-detail": () => ({ ...failedTurn(), ui: { ...failedTurn().ui, detail: true } }),
  "limited-remote": limited,
};

/** The five states of plan section 2.3, also kept at the PTY screen sizes. */
export const SCREEN_STATES = ["idle-new", "streaming", "approval", "background", "error"];
export const WIDTHS = [80, 120, 180];
export const SCREENS: [number, number][] = [
  [80, 24],
  [120, 40],
  [180, 50],
];
