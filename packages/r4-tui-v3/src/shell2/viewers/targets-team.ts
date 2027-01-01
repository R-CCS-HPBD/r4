/**
 * The team-up, loop and plan-run viewers: what they show and how it is read
 * (2026-12-24, next-shell parity wave; audit rows TEAM-1, TEAM-5, TEAM-7,
 * LOOP-1, PRUN-2, PRUN-3).
 *
 * Before, Enter on a team-up, a role, a loop or a plan run opened a child
 * Thread, and none of them has turns: an empty page. The classic shell had
 * an overlay per kind (the Team detail, the loop card, the plan result
 * notice). Each is one viewer here, read-only and followed while the thing
 * runs; what the overlays did with letters is a verb of the viewer's menu.
 *
 * Pure but for `readTeamTarget`, which sends the reads. Replies come off
 * the wire: every field is checked. Nothing is invented: a field no reply
 * and no event carried is left out of the view.
 *
 * | Target | Reads | Also |
 * |---|---|---|
 * | `team` | `teamup.status { session_id }` | the team's `team_event` lines (which role works, last answers, how the run ended) |
 * | `team`, `part: "logs"` | `teamup.logs { session_id, limit }` | text |
 * | `loop` | `research_loop.status { loop_id }` (tracks, recent iterations) | `loops.status { loop_id }` (the totals); a failed second read leaves the first on screen |
 * | `planrun` | `team.plan_result { run_id }` | the run's `team_event` lines (its agents and their results), the `team.runs` row |
 */

import { type TaskSources, type TeamRunSource, liveLine, planCounts } from "../../../../r4-console-core/src/tasks/index";
import { type StateKey, parseStamp } from "../../../../r4-console-core/src/render/index";
import type { Task } from "../../../../r4-console-core/src/view/index";
import { stepState } from "./dag-model";
import { VIEW_TIMEOUT_MS, type ViewerContent, type ViewerLoad, type ViewerTarget } from "./types";

type Rec = Readonly<Record<string, unknown>>;

/** Changelog entries asked of `teamup.logs` (the classic asked for 12 and
 * showed them in a notice; a viewer scrolls). */
export const TEAM_LOG_LIMIT = 200;
/** Event lines listed under `recent` (the overview) and under a role. */
export const RECENT_MAX = 8;
export const ROLE_ACTIVITY_MAX = 12;
/** A hidden loop (the server's owner-scoped 404), when it gives no words. */
export const LOOP_HIDDEN = "that loop is not yours to read, or is gone";

// ── reading fields off the wire ─────────────────────────────────────────────

function rec(value: unknown): Rec | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : undefined;
}

function word(row: Rec | undefined, key: string): string {
  const value = row?.[key];
  return typeof value === "string" ? value : "";
}

function num(row: Rec | undefined, key: string): number | null {
  const value = row?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function rows(value: unknown): Rec[] {
  return Array.isArray(value) ? value.map(rec).filter((one): one is Rec => one !== undefined) : [];
}

function words(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((one): one is string => typeof one === "string" && one !== "") : [];
}

const TEAM_WORDS: Readonly<Record<string, StateKey>> = {
  thinking: "running",
  active: "running",
  executing: "running",
  idle: "waiting",
  paused: "waiting",
  pending: "waiting",
  created: "waiting",
  complete: "done",
  partial: "done",
};

/** The state a status word of a team, a role, a loop, a track or a plan
 * agent reads as (the glyph of the core's one table). */
export function teamState(status: string): StateKey {
  const key = status.toLowerCase();
  return Object.hasOwn(TEAM_WORDS, key) ? (TEAM_WORDS[key] as StateKey) : stepState(key);
}

// ── the views ───────────────────────────────────────────────────────────────

/** One event as a row: when, and what happened. */
export interface EventView {
  /** Epoch milliseconds; null when the line carries no time. */
  at: number | null;
  text: string;
}

export interface TeamRoleView {
  role: string;
  status: string;
  /** "" when the status names none. */
  model: string;
  sent: number | null;
  received: number | null;
  /** The task it was given. */
  task: string;
  /** Its newest error. */
  error: string;
  /** The last fact of it on one line (an event's, else nothing). */
  last: string;
  /** Its last answer of this console's events, whole (the server cuts it at 1200). */
  final: string;
  prompt: string;
  /** `default` or `override`; "" when the status does not say. */
  promptSource: string;
  lastActionAt: number | null;
  /** What it did, oldest first. */
  activity: EventView[];
}

export interface TeamView {
  teamId: string;
  name: string;
  status: string;
  crew: string;
  iteration: number | null;
  maxIterations: number | null;
  startedAt: number | null;
  updatedAt: number | null;
  /** The best result so far (`current_sota`) on one line; "" when none. */
  best: string;
  /** How the last run ended; "" before one did. */
  outcome: string;
  roles: TeamRoleView[];
  /** The one role shown in full; absent: every role. */
  role?: string;
  recent: EventView[];
  utcOffsetMin: number;
  /** Which events the view was built from (`ringMark`). */
  mark: string;
}

export interface LoopTrackView {
  id: string;
  status: string;
  hypothesis: string;
  turns: number | null;
}

export interface LoopIterationView {
  n: string;
  phase: string;
  status: string;
  hypothesis: string;
  /** The iteration's summary: `key: value` per scalar entry. */
  summary: string[];
}

export interface LoopView {
  loopId: string;
  goal: string;
  status: string;
  phase: string;
  iteration: number | null;
  maxIterations: number | null;
  /** The totals of `loops.status`; null: that read failed or lacks them. */
  hypotheses: number | null;
  experiments: number | null;
  findings: number | null;
  successRate: number | null;
  startedAt: number | null;
  completedAt: number | null;
  /** Where it runs (`local`, `umrs`), and whether it survives a crash. */
  runtime: string;
  durable: boolean | null;
  tracks: LoopTrackView[];
  maxTracks: number | null;
  iterations: LoopIterationView[];
  utcOffsetMin: number;
}

export interface PlanAgentView {
  agent: string;
  status: string;
  model: string;
  tokens: number | null;
  /** The answer's first words, or why it has none. */
  line: string;
}

export interface PlanRunView {
  runId: string;
  plan: string;
  status: string;
  error: string;
  stage: string;
  phase: string;
  attempt: string;
  /** Agents started, answered, without an answer; null: nobody said. */
  started: number | null;
  ok: number | null;
  failed: number | null;
  tokens: number | null;
  elapsedSec: number | null;
  budgetWarning: boolean;
  problems: string[];
  note: string;
  next: string;
  resultPath: string;
  venue: string;
  /** The names of the result's outputs; null: the reply has no output. */
  outputs: string[] | null;
  outputTruncated: boolean;
  /** `<step> · <status>` per step of the reply. */
  steps: string[];
  agents: PlanAgentView[];
  /** The agent the viewer was opened for. */
  agent?: string;
  recent: EventView[];
  utcOffsetMin: number;
  /** Which events the view was built from (`ringMark`). */
  mark: string;
}

// ── a team-up ───────────────────────────────────────────────────────────────

/** What names the state of a ring: its length and its newest line's time.
 * A view built from another mark is behind its events. */
export function ringMark(ring: readonly Rec[]): string {
  return `${ring.length}:${word(ring.at(-1), "emitted_at")}:${word(ring.at(-1), "kind")}`;
}

function at(line: Rec): number | null {
  return parseStamp(line.emitted_at) ?? null;
}

function join(parts: readonly string[], separator = " "): string {
  return parts.filter((part) => part !== "").join(separator);
}

type EventText = (line: Rec) => string;

function activityText(line: Rec): string {
  const kind = word(line, "activity_kind");
  if (kind === "thinking") return "";
  const failed = kind === "tool_result" && word(line, "status") === "error";
  const verb = kind === "tool_result" ? (failed ? "failed" : "got") : "called";
  return liveLine(join([verb, word(line, "name"), word(line, "preview")]));
}

function finishedText(line: Rec): string {
  const n = num(line, "iteration") ?? "?";
  const thrown = liveLine(line.error_text);
  if (thrown !== "") return `iteration ${n} failed: ${thrown}`;
  const errors = rows(line.errors).length;
  if (errors > 0) return `iteration ${n} done, ${errors} ${errors === 1 ? "role" : "roles"} failed`;
  return line.continued === true ? `iteration ${n} done, continues` : `iteration ${n} done (${word(line, "status") || "complete"})`;
}

/** What one event says about its role (the role is named by the caller). */
const ROLE_TEXT: Readonly<Record<string, EventText>> = {
  agent_message: (line) => liveLine(`said: ${word(line, "preview")}`),
  agent_activity: activityText,
};

/** What one event says about the team. */
const TEAM_TEXT: Readonly<Record<string, EventText>> = {
  team_started: (line) => join(["started", word(line, "crew") === "" ? "" : `crew ${word(line, "crew")}`], " · "),
  iteration_started: (line) => `iteration ${num(line, "iteration") ?? "?"} started`,
  run_finished: finishedText,
};

function eventText(line: Rec): string {
  const kind = word(line, "kind");
  if (Object.hasOwn(TEAM_TEXT, kind)) return (TEAM_TEXT[kind] as EventText)(line);
  const said = Object.hasOwn(ROLE_TEXT, kind) ? (ROLE_TEXT[kind] as EventText)(line) : "";
  return said === "" ? "" : `${word(line, "role") || "?"} ${said}`;
}

/** The newest `cap` events that say something, oldest first. */
function recentEvents(ring: readonly Rec[], cap: number): EventView[] {
  return ring.flatMap((line) => (eventText(line) === "" ? [] : [{ at: at(line), text: eventText(line) }])).slice(-cap);
}

function roleEvents(ring: readonly Rec[], role: string): EventView[] {
  const mine = ring.filter((line) => word(line, "role") === role && Object.hasOwn(ROLE_TEXT, word(line, "kind")));
  return mine.flatMap((line) => {
    const text = (ROLE_TEXT[word(line, "kind")] as EventText)(line);
    return text === "" ? [] : [{ at: at(line), text }];
  }).slice(-ROLE_ACTIVITY_MAX);
}

/** The role's last answer in the ring, whole. */
function finalAnswer(ring: readonly Rec[], role: string): string {
  const said = ring.filter((line) => word(line, "kind") === "agent_message" && word(line, "role") === role);
  return word(said.at(-1), "preview");
}

function roleView(name: string, row: Rec | undefined, ring: readonly Rec[]): TeamRoleView {
  const activity = roleEvents(ring, name);
  return {
    role: name,
    status: word(row, "status"),
    model: word(row, "model"),
    sent: num(row, "messages_sent"),
    received: num(row, "messages_received"),
    task: word(row, "current_task"),
    error: words(row?.errors).at(-1) ?? "",
    last: activity.at(-1)?.text ?? "",
    final: finalAnswer(ring, name),
    prompt: word(row, "prompt"),
    promptSource: word(row, "prompt_source"),
    lastActionAt: parseStamp(row?.last_action_at) ?? null,
    activity,
  };
}

function bestText(sota: Rec | undefined): string {
  const value = num(sota, "value");
  if (value === null) return "";
  const by = join([word(sota, "agent"), word(sota, "technique")], ", ");
  return join([`${word(sota, "metric_type") || "metric"} ${value}`, by === "" ? "" : `by ${by}`, liveLine(word(sota, "description"))], " · ");
}

/** The roles of a status: its `agents`, in the reply's order; else the
 * names the events gave. */
function roleNames(agents: Rec | undefined, ring: readonly Rec[]): string[] {
  const named = Object.keys(agents ?? {});
  if (named.length > 0) return named;
  return [...new Set(ring.map((line) => word(line, "role")).filter((role) => role !== ""))];
}

/** A team-up from its status reply and its events; null when the reply is
 * not a status (no `session_id`). */
export function teamView(target: Extract<ViewerTarget, { kind: "team" }>, reply: unknown, ring: readonly Rec[], utcOffsetMin = 0): TeamView | null {
  const status = rec(reply);
  if (word(status, "session_id") === "") return null;
  const agents = rec(status?.agents);
  const finished = ring.filter((line) => word(line, "kind") === "run_finished").at(-1);
  return {
    teamId: word(status, "session_id"),
    name: word(status, "name"),
    status: word(status, "status"),
    crew: word(status, "crew_pack"),
    iteration: num(status, "iteration"),
    maxIterations: num(status, "max_iterations"),
    startedAt: parseStamp(status?.started_at) ?? null,
    updatedAt: parseStamp(status?.updated_at) ?? null,
    best: bestText(rec(status?.current_sota)),
    outcome: finished === undefined ? "" : finishedText(finished),
    roles: roleNames(agents, ring).map((name) => roleView(name, rec(agents?.[name]), ring)),
    ...(target.role === undefined ? {} : { role: target.role }),
    recent: recentEvents(ring, RECENT_MAX),
    utcOffsetMin,
    mark: ringMark(ring),
  };
}

/** The changelog of a team-up (`teamup.logs`) as text. */
export function teamLogsText(reply: unknown): string | null {
  const entries = rec(reply)?.entries;
  if (!Array.isArray(entries)) return null;
  const lines = words(entries);
  return lines.length === 0 ? "no log entries yet" : lines.join("\n");
}

// ── a loop ──────────────────────────────────────────────────────────────────

function scalar(value: unknown): string {
  if (typeof value === "string") return value;
  return typeof value === "number" || typeof value === "boolean" ? String(value) : "";
}

/** `key: value` for each entry of an iteration's summary that is one value. */
function summaryRows(summary: Rec | undefined): string[] {
  return Object.entries(summary ?? {}).flatMap(([key, value]) => (scalar(value).trim() === "" ? [] : [`${key}: ${scalar(value)}`]));
}

function iterationView(row: Rec): LoopIterationView {
  return {
    n: scalar(row.iteration_number) || "?",
    phase: word(row, "phase"),
    status: word(row, "status"),
    hypothesis: word(row, "hypothesis"),
    summary: summaryRows(rec(row.summary)),
  };
}

function trackView(row: Rec): LoopTrackView {
  return { id: word(row, "track_id") || "?", status: word(row, "status"), hypothesis: word(row, "hypothesis"), turns: num(row, "turns") };
}

/** What both replies may say: the live one wins. */
function loopHead(row: Rec, sums: Rec | undefined): Pick<LoopView, "goal" | "status" | "phase" | "iteration" | "maxIterations"> {
  const first = (key: string): string => word(row, key) || word(sums, key);
  return {
    goal: first("research_goal"),
    status: first("status"),
    phase: first("phase"),
    iteration: num(row, "current_iteration") ?? num(sums, "current_iteration"),
    maxIterations: num(row, "max_iterations") ?? num(sums, "max_iterations"),
  };
}

/** What only `loops.status` says: the totals and the times. */
function loopTotals(sums: Rec | undefined): Pick<LoopView, "hypotheses" | "experiments" | "findings" | "successRate" | "startedAt" | "completedAt"> {
  return {
    hypotheses: num(sums, "total_hypotheses_tested"),
    experiments: num(sums, "total_experiments_run"),
    findings: num(sums, "total_findings"),
    successRate: num(sums, "success_rate"),
    startedAt: parseStamp(sums?.started_at) ?? null,
    completedAt: parseStamp(sums?.completed_at) ?? null,
  };
}

/** A loop from `research_loop.status` and (when it answered) `loops.status`.
 * `{ error }` for a loop the server hides or a reply that is no loop. */
export function loopView(loopId: string, detail: unknown, totals: unknown, utcOffsetMin = 0): LoopView | { error: string } {
  const row = rec(detail);
  if (row?.found === false) return { error: word(row, "message") || LOOP_HIDDEN };
  const sums = rec(totals);
  if (row === undefined || (word(row, "status") === "" && word(sums, "status") === "")) return { error: "the loop is not readable" };
  return {
    loopId: word(row, "loop_id") || loopId,
    ...loopHead(row, sums),
    ...loopTotals(sums),
    runtime: word(row, "runtime"),
    durable: typeof row.durable === "boolean" ? row.durable : null,
    tracks: rows(row.tracks).map(trackView),
    maxTracks: num(row, "max_tracks"),
    iterations: rows(row.recent_iterations).map(iterationView),
    utcOffsetMin,
  };
}

// ── a plan run ──────────────────────────────────────────────────────────────

const AGENT_END: Readonly<Record<string, string>> = { agent_result: "ok", agent_failed: "failed", agent_cancelled: "cancelled" };

function agentPatch(line: Rec, known: PlanAgentView): PlanAgentView {
  const kind = word(line, "kind");
  if (kind === "agent_started") return { ...known, status: "running", model: word(line, "model") || known.model, line: "" };
  if (!Object.hasOwn(AGENT_END, kind)) return known;
  const said = kind === "agent_result" ? word(line, "preview") : join([word(line, "reason"), words(line.refused_tools).join(", ")], " · refused ");
  return { ...known, status: AGENT_END[kind] as string, tokens: num(line, "tokens") ?? known.tokens, line: said };
}

/** The agents the run's events named, in the order they started. */
function planAgents(ring: readonly Rec[]): PlanAgentView[] {
  const agents = new Map<string, PlanAgentView>();
  for (const line of ring) {
    const name = word(line, "agent");
    if (name === "") continue;
    agents.set(name, agentPatch(line, agents.get(name) ?? { agent: name, status: "running", model: "", tokens: null, line: "" }));
  }
  return [...agents.values()];
}

const PLAN_TEXT: Readonly<Record<string, EventText>> = {
  plan_started: () => "started",
  phase: (line) => `phase ${word(line, "phase") || "?"}`,
  gate_requested: (line) => liveLine(`gate ${word(line, "gate") || "?"} asks you: ${word(line, "prompt")}`),
  gate_answered: (line) => `gate ${word(line, "gate") || "?"} ${line.approved === true ? "approved" : "not approved"}`,
  budget_warning: () => "80% of the token budget spent",
  budget_exhausted: (line) => liveLine(word(line, "text")) || "the token budget is spent",
  plan_log: (line) => liveLine(word(line, "text")),
  plan_finished: (line) => join([`finished: ${word(line, "status") || "?"}`, liveLine(word(line, "error"))], " · "),
};

function planEvents(ring: readonly Rec[]): EventView[] {
  return ring.flatMap((line) => {
    const kind = word(line, "kind");
    const text = Object.hasOwn(PLAN_TEXT, kind) ? (PLAN_TEXT[kind] as EventText)(line) : "";
    return text === "" ? [] : [{ at: at(line), text }];
  }).slice(-RECENT_MAX);
}

function stepRows(steps: Rec | undefined): string[] {
  return Object.entries(steps ?? {}).map(([name, value]) => join([name, word(rec(value), "status") || word(rec(value), "state")], " · "));
}

/** The counts of the run: the reply's progress, else what the list row and
 * the events add up to (`planCounts`); null when nobody said. */
function runCounts(progress: Rec | undefined, source: TeamRunSource | undefined): Pick<PlanRunView, "started" | "ok" | "failed" | "tokens"> {
  const listed = listedCounts(source);
  return {
    started: listed.started,
    ok: num(progress, "agents_ok") ?? listed.ok,
    failed: num(progress, "agents_null") ?? listed.failed,
    tokens: num(progress, "tokens") ?? listed.tokens,
  };
}

const NO_COUNTS = { started: null, ok: null, failed: null, tokens: null };

/** What the list row and the events add up to; nulls when no agent started. */
function listedCounts(source: TeamRunSource | undefined): Pick<PlanRunView, "started" | "ok" | "failed" | "tokens"> {
  if (source === undefined) return NO_COUNTS;
  const counted = planCounts(source);
  const tokens = counted.tokens ?? null;
  if (counted.started === 0) return { ...NO_COUNTS, tokens };
  return { started: counted.started, ok: counted.ok, failed: counted.failed, tokens };
}

/** What the run left: its words to the user, its file and its outputs. */
function runResult(row: Rec): Pick<PlanRunView, "error" | "problems" | "note" | "next" | "resultPath" | "venue" | "outputs" | "outputTruncated" | "steps"> {
  const output = rec(row.output);
  return {
    error: word(row, "error"),
    problems: words(row.problems),
    note: word(row, "note"),
    next: word(row, "next"),
    resultPath: word(row, "result_path"),
    venue: word(row, "venue"),
    outputs: output === undefined ? null : Object.keys(output),
    outputTruncated: row.output_truncated === true,
    steps: stepRows(rec(row.steps)),
  };
}

function runWhere(progress: Rec | undefined, source: TeamRunSource | undefined): Pick<PlanRunView, "stage" | "phase" | "attempt" | "elapsedSec" | "budgetWarning"> {
  return {
    stage: word(progress, "stage"),
    phase: word(progress, "phase") || (source?.phase ?? ""),
    attempt: word(progress, "attempt"),
    elapsedSec: num(progress, "elapsed_sec"),
    budgetWarning: progress?.budget_warning === true,
  };
}

/** A plan run from `team.plan_result`, its events and its list row; null
 * when the reply is no object. */
export function planRunView(
  target: Extract<ViewerTarget, { kind: "planrun" }>,
  reply: unknown,
  ring: readonly Rec[],
  source: TeamRunSource | undefined,
  utcOffsetMin = 0,
): PlanRunView | null {
  const row = rec(reply);
  if (row === undefined) return null;
  const progress = rec(row.progress);
  return {
    runId: word(row, "run_id") || target.runId,
    plan: word(row, "plan") || (source?.name ?? ""),
    status: word(row, "status") || (source?.status ?? ""),
    ...runWhere(progress, source),
    ...runCounts(progress, source),
    ...runResult(row),
    agents: planAgents(ring),
    ...(target.agent === undefined ? {} : { agent: target.agent }),
    recent: planEvents(ring),
    utcOffsetMin,
    mark: ringMark(ring),
  };
}

// ── which viewer a Task opens ───────────────────────────────────────────────

type DetailShape =
  | { kind: "team"; teamId: string; role?: string }
  | { kind: "loop"; loopId: string }
  | { kind: "planrun"; runId: string; agent?: string };

function tail(id: string | undefined, prefix: string): string {
  return id !== undefined && id.startsWith(prefix) ? id.slice(prefix.length) : "";
}

const PLAN_AGENT = "planagent:";

function agentShape(task: Task): DetailShape | undefined {
  const runId = task.id.startsWith(PLAN_AGENT) ? tail(task.parentId, "teamrun:") : "";
  return runId === "" ? undefined : { kind: "planrun", runId, agent: task.title };
}

function teamShape(task: Task): DetailShape | undefined {
  const runId = task.external?.runId;
  if (runId !== undefined && runId !== "") return { kind: "planrun", runId };
  const teamId = tail(task.id, "teamup:");
  return teamId === "" ? undefined : { kind: "team", teamId };
}

const SHAPES: Readonly<Record<string, (task: Task) => DetailShape | undefined>> = {
  teamup: teamShape,
  role: (task) => {
    const teamId = tail(task.parentId, "teamup:");
    return teamId === "" ? undefined : { kind: "team", teamId, role: task.title };
  },
  loop: (task) => (tail(task.id, "loop:") === "" ? undefined : { kind: "loop", loopId: tail(task.id, "loop:") }),
  iteration: (task) => (tail(task.parentId, "loop:") === "" ? undefined : { kind: "loop", loopId: tail(task.parentId, "loop:") }),
  agent: agentShape,
};

/**
 * The viewer Enter opens for a Task, or undefined when it has none (a real
 * sub-agent keeps its child Thread; a run, a step and a job have their own
 * viewers).
 *
 * | Task | Target |
 * |---|---|
 * | `teamup` with `external.runId` (a plan run) | `{ kind: "planrun", runId }` |
 * | `teamup` `teamup:<id>` | `{ kind: "team", teamId }` |
 * | `role` under `teamup:<id>` | `{ kind: "team", teamId, role: task.title }` |
 * | `loop` `loop:<id>` | `{ kind: "loop", loopId }` |
 * | `iteration` under `loop:<id>` | `{ kind: "loop", loopId }` |
 * | `agent` `planagent:…` under `teamrun:<id>` | `{ kind: "planrun", runId, agent: task.title }` |
 */
export function detailTarget(task: Task): ViewerTarget | undefined {
  const shape = Object.hasOwn(SHAPES, task.kind) ? (SHAPES[task.kind] as (task: Task) => DetailShape | undefined)(task) : undefined;
  if (shape === undefined) return undefined;
  return { ...shape, sid: task.sessionId, taskId: task.id, title: task.title === "" ? task.kind : task.title };
}

/** The viewer of a Task's `logs` verb when it is one of this module's: a
 * team-up's changelog; for the other kinds the same viewer as Enter. */
export function logsTarget(task: Task): ViewerTarget | undefined {
  const target = detailTarget(task);
  if (target?.kind !== "team" || target.role !== undefined) return target;
  return { ...target, part: "logs", title: `${target.title} log` };
}

// ── the reads ───────────────────────────────────────────────────────────────

/** What the reads need (`ViewerRuntime`, `state/runtime.ts`). */
export interface TeamReadPort {
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  teamEvents?(sessionId: string): readonly Rec[];
  planEvents?(runId: string): readonly Rec[];
  taskSources?(): TaskSources;
  utcOffsetMin?(): number | undefined;
}

function ready(content: ViewerContent): ViewerLoad {
  return { phase: "ready", content };
}

function failed(message: string): ViewerLoad {
  return { phase: "error", message };
}

async function readTeam(port: TeamReadPort, target: Extract<ViewerTarget, { kind: "team" }>): Promise<ViewerLoad> {
  if (target.part === "logs") {
    const text = teamLogsText(await port.request("teamup.logs", { session_id: target.teamId, limit: TEAM_LOG_LIMIT }, VIEW_TIMEOUT_MS));
    return text === null ? failed("the team-up's log is not readable") : ready({ kind: "text", text });
  }
  const reply = await port.request("teamup.status", { session_id: target.teamId }, VIEW_TIMEOUT_MS);
  const team = teamView(target, reply, port.teamEvents?.(target.teamId) ?? [], port.utcOffsetMin?.() ?? 0);
  return team === null ? failed("the team-up is not readable") : ready({ kind: "team", team });
}

async function readLoop(port: TeamReadPort, target: Extract<ViewerTarget, { kind: "loop" }>): Promise<ViewerLoad> {
  const params = { loop_id: target.loopId };
  const detail = await port.request("research_loop.status", params, VIEW_TIMEOUT_MS);
  // The totals are a second store's: without them the loop is still shown.
  const totals = rec(detail)?.found === false ? undefined : await port.request("loops.status", params, VIEW_TIMEOUT_MS).catch(() => undefined);
  const loop = loopView(target.loopId, detail, totals, port.utcOffsetMin?.() ?? 0);
  return "error" in loop ? failed(loop.error) : ready({ kind: "loop", loop });
}

async function readPlanRun(port: TeamReadPort, target: Extract<ViewerTarget, { kind: "planrun" }>): Promise<ViewerLoad> {
  const reply = await port.request("team.plan_result", { run_id: target.runId }, VIEW_TIMEOUT_MS);
  const source = port.taskSources?.().plans?.find((run) => run.run_id === target.runId);
  const run = planRunView(target, reply, port.planEvents?.(target.runId) ?? [], source, port.utcOffsetMin?.() ?? 0);
  return run === null ? failed("the plan run is not readable") : ready({ kind: "planrun", run });
}

/** The read of a team-up, a loop or a plan run; undefined for any other
 * target (the caller reads it its own way). May reject: the caller turns a
 * rejection into the failed state. */
export function readTeamTarget(port: TeamReadPort, target: ViewerTarget): Promise<ViewerLoad> | undefined {
  if (target.kind === "team") return readTeam(port, target);
  if (target.kind === "loop") return readLoop(port, target);
  return target.kind === "planrun" ? readPlanRun(port, target) : undefined;
}

/** Whether events arrived since the view on screen was built (2026-12-24,
 * audit TEAM-2): the viewer reads again at once, not on its 3 s tick, so a
 * role that starts to think is seen when it does. */
export function teamBehind(target: ViewerTarget, content: ViewerContent, port: Pick<TeamReadPort, "teamEvents" | "planEvents">): boolean {
  if (target.kind === "team" && content.kind === "team") return ringMark(port.teamEvents?.(target.teamId) ?? []) !== content.team.mark;
  if (target.kind === "planrun" && content.kind === "planrun") return ringMark(port.planEvents?.(target.runId) ?? []) !== content.run.mark;
  return false;
}

/** Whether what is on screen still moves: the viewer reads it again. */
export function teamFollowed(content: ViewerContent): boolean {
  const live = (status: string): boolean => ["running", "waiting", "needsYou"].includes(teamState(status)) && status !== "";
  if (content.kind === "team") return live(content.team.status);
  if (content.kind === "loop") return live(content.loop.status);
  return content.kind === "planrun" && live(content.run.status);
}
