/**
 * The rich canned turns (UI overhaul plan 2026-11-24, lane UX-F1): one
 * canonical `fx rich` turn that walks every transcript block the new shell
 * must render, and the two rate-limited turns: `fx fail` (the model
 * endpoint's 429) and `fx quota` (the platform's own request quota), each
 * after a partial reply.
 *
 * Only the content is fixture text. Every shape around it is what the real
 * companion sends (r4/src/r4/companion/agent.py `_emit` call sites and
 * ui/bridge_server.py `_forward_event`): tool names are registry names, tool
 * arguments ride as the JSON string the model wrote, failure texts are
 * `_tool_failure_text`'s. The reducer lanes replay the recording of these
 * turns (recordings/), so a change here needs the recordings refreshed
 * (journeys-rich.test.ts says how).
 */

import type { AgentFixture, ToolFixture, TurnScript, TurnStep } from "./turns";

/** The 40-line pick table `file_read` returns (header + 39 rows). */
const PICKS_CSV = ["station,phase,residual_s", ...Array.from({ length: 39 }, (_, i) => `ST${String(i + 1).padStart(2, "0")},P,${((i % 7) - 3) / 10}`)].join("\n");

/** tool_selection.py step_record: 31 of 125 schemas callable, two skills on. */
export const RICH_SELECTION: Record<string, unknown> = {
  step_index: 0,
  available_tools: 125,
  discovered: { builtin: 118, mcp: 7 },
  filtered_out: { family: { count: 94, sample: ["job_submit", "endpoint_up", "kg_ingest"] } },
  candidate_tools: 31,
  selected_tools: [],
  selected_skills: ["code", "residual-report"],
  strategy: "family",
  ranking: null,
  selection_latency_ms: 4,
  schema_tokens_estimate: { before: 18906, after: 4120, skill_bodies: 640 },
  warnings: [],
  would_filter: {},
  wire_tools: 125,
  callable_tools: 31,
  wire_schema_tokens: 18906,
  skills_activated: [{ name: "residual-report", trigger: "residuals" }],
};

/** Five reads in a row: more than the fold rule's four (plan §2.5). */
const READS: ToolFixture[] = [
  { id: "call_fx_01", name: "file_read", args: { path: "data/picks.csv" }, result: PICKS_CSV, ms: 120 },
  { id: "call_fx_02", name: "file_read", args: { path: "data/stations.csv" }, result: "station,lat,lon\nST01,35.1,139.2\nST02,35.4,139.9", ms: 80 },
  { id: "call_fx_03", name: "grep_search", args: { pattern: "residual", path: "src" }, result: "src/fit.py:12:def residuals(picks):\nsrc/fit.py:31:    return residuals(picks)", ms: 90 },
  { id: "call_fx_04", name: "list_dir", args: { path: "fit_out" }, result: "residuals.png\nreport.md", ms: 40 },
  { id: "call_fx_05", name: "glob_search", args: { pattern: "**/*.py" }, result: "src/fit.py\nsrc/io.py\ntests/test_fit.py", ms: 60 },
];

const FIT_TIMEOUT: ToolFixture = {
  id: "call_fx_07",
  name: "python_exec",
  args: { code: "import fit\nfit.run('data/picks.csv')" },
  result: "Error executing python_exec: timeout after 120s",
  ms: 200,
};

const FIT_SHELL: ToolFixture = {
  id: "call_fx_08",
  name: "shell_exec",
  args: { command: "python src/fit.py --station all" },
  result: "fit ok: 39 stations, rms 0.21 s\nwrote fit_out/residuals.png",
  ms: 800,
  approval: "Run shell command: python src/fit.py --station all",
};

/** The reviewer sub-agent of the canonical turn. Its ids are fixed so the
 * recording and the child-session inspector agree. */
export const RICH_AGENT: AgentFixture = {
  agentId: "fxagent00001",
  parentAgentId: "fxlead000001",
  childSessionId: "fx-child-0001",
  task: "check the fit residuals",
  model: "fixture-fast",
  result: "residuals look gaussian",
  durationMs: 41_000,
};

const SPAWN_TOOL: ToolFixture = {
  id: "call_fx_10",
  name: "async_agent_spawn",
  args: { task: RICH_AGENT.task },
  // agent.spawn_subagent_async's return text.
  result: `Background agent ${RICH_AGENT.agentId} started on the task. Its result will arrive as a <subagent-notification> in a later round — keep working; do not wait idle for it.`,
  ms: 30,
  spawn: RICH_AGENT,
};

const REPORT_WRITE: ToolFixture = {
  id: "call_fx_11",
  name: "file_write",
  args: { path: "fit_out/report.md", content: "# Residual fit\n\nrms 0.21 s over 39 stations.\n" },
  result: "Wrote fit_out/report.md (3 lines)",
  ms: 70,
};

const RICH_REPLY = [
  "RICH-TURN-DONE",
  "",
  "## Residual fit",
  "",
  "The fit ran on **39 stations** with the `ak135` model [S1].",
  "",
  "| station | rms (s) |",
  "|---|---|",
  "| ST01 | 0.18 |",
  "| ST02 | 0.24 |",
  "",
  "- figure: `fit_out/residuals.png`",
  "- report: `fit_out/report.md`",
].join("\n");

/** The selection record of a later model call: same offer, no new skill. */
function selectionAt(stepIndex: number): TurnStep {
  return { selection: { ...RICH_SELECTION, step_index: stepIndex, skills_activated: [] } };
}

function readRound(): TurnStep[] {
  return [
    { thinking: "The picks come first; " },
    { wait: 150 },
    { thinking: "then one fit per station. " },
    { thinking: null },
    { chunk: "I will read the picks, then fit per station. " },
    { usage: { prompt: 9200, completion: 310, usd: 0.0041 } },
    ...READS.map((tool): TurnStep => ({ tool })),
  ];
}

function gatedRound(): TurnStep[] {
  return [
    selectionAt(1),
    { round: true },
    { chunk: "The reads are in. Fetching the reference model. " },
    { usage: { prompt: 10400, completion: 180, usd: 0.0037 } },
    { blocked: { id: "call_fx_06", name: "web_fetch", args: { url: "https://example.org/ak135.json" } } },
    { toolError: FIT_TIMEOUT },
    { tool: FIT_SHELL },
    { ask: { id: "call_fx_09", question: "Which velocity model?", options: ["1-D ak135", "3-D local"] } },
  ];
}

function reviewRound(): TurnStep[] {
  return [
    selectionAt(2),
    { round: true },
    { chunk: "A reviewer checks the residuals while I write the report. " },
    { usage: { prompt: 11800, completion: 240, usd: 0.0042 } },
    { tool: SPAWN_TOOL },
    { tool: REPORT_WRITE },
    { wait: 300 },
    { agentResult: RICH_AGENT },
    selectionAt(3),
    { round: true },
    { usage: { prompt: 12600, completion: 420, usd: 0.0049 } },
  ];
}

/** `fx rich`: context, selection, thinking, five reads, a blocked tool, a
 * tool error, an approved shell call, a question, a sub-agent, a write, a
 * cited markdown reply, usage on every round. */
export function richTurn(): TurnScript {
  return {
    preamble: [{ context: { n: 3, status: "sufficient" } }, { selection: RICH_SELECTION }],
    steps: [...readRound(), ...gatedRound(), ...reviewRound()],
    reply: RICH_REPLY,
    citations: [
      {
        sid: "S1",
        artifact_id: "fx-artifact-ak135",
        title: "ak135 travel-time tables",
        kind: "passage",
        preview: "Travel times for the ak135 one-dimensional velocity model.",
      },
    ],
  };
}

/** How long the second tool of `fx stream` runs: long enough for a PTY
 * journey to read the screen of a turn that is still streaming. */
export const STREAM_HOLD_MS = 20_000;

/** `fx stream` (lane UX-S1, 2026-11-26): the streaming screen of plan
 * mockup 80-B, held still. Retrieval and tool selection, a thought, a line
 * of prose, one tool that finishes and one that keeps running. */
export function streamingTurn(holdMs = STREAM_HOLD_MS): TurnScript {
  return {
    preamble: [{ context: { n: 3, status: "sufficient" } }, { selection: RICH_SELECTION }],
    steps: [
      { thinking: "The user wants a fit of the residuals. " },
      { wait: 150 },
      { thinking: null },
      { chunk: "I will look at the data files first. " },
      { usage: { prompt: 3900, completion: 200, usd: 0.0021 } },
      { tool: { id: "call_fs_01", name: "list_dir", args: { path: "data" }, result: "picks.csv\nstations.csv", ms: 200 } },
      { tool: { id: "call_fs_02", name: "file_read", args: { path: "data/picks.csv" }, result: PICKS_CSV, ms: holdMs } },
    ],
    reply: "STREAM-TURN-DONE",
  };
}

/** quota_notice.RATE_LIMIT_HINT, which bridge_server attaches to a 429. */
export const RATE_LIMIT_HINT = "Rate limited — check /quota first (owner-scoped gauge), or switch models.";

/** A partial reply and one tool, then the second model call raises `fail`. */
function rateLimitedTurn(fail: NonNullable<TurnScript["fail"]>): TurnScript {
  return {
    preamble: [selectionAt(0)],
    steps: [
      { chunk: "Looking at the picks first. " },
      { usage: { prompt: 9100, completion: 60, usd: 0.0031 } },
      { tool: READS[0]! },
      selectionAt(1),
      { round: true },
    ],
    reply: "",
    fail,
  };
}

/** `fx fail`: the model endpoint's own 429 (r4._http: RateLimitError
 * "Rate limit exceeded: <detail>"). */
export function failingTurn(): TurnScript {
  return rateLimitedTurn({
    type: "RateLimitError",
    message: "Rate limit exceeded: 429 Too Many Requests (requests per minute)",
    hint: RATE_LIMIT_HINT,
  });
}

/** `fx quota`: the platform's request quota refused the call, the hosted
 * service's 429. agent `_retry_on_or_raise` runs quota_notice.raise_quota_notice
 * first, so the console gets a QuotaRefusedError whose message is the
 * quota_notice line. The retry delay is in that text only: the bridge's
 * error reply has `type`, `message` and `hint`, no retry-after field. */
export function quotaTurn(): TurnScript {
  return rateLimitedTurn({
    type: "QuotaRefusedError",
    message: "Request rate limit reached (60 requests/minute for user alice); try again in 20s. A platform admin can raise it.",
    hint: RATE_LIMIT_HINT,
  });
}
