/**
 * The job viewer (shell2 parity J2, 2026-12-04): a durable job's status,
 * its attempts timeline (`get_job`, the classic `/job <id>` overlay's
 * "attempt timeline") and its execution traces (`traces.job`, the classic
 * Work pane's `t`). Pure: replies in, lines out. The replies come off the
 * wire: every field is checked; text is cleaned by `frame.ts` before it is
 * drawn (`cleanJob`).
 */

import { type GlyphOptions, type Line, SEP, span, stateGlyph, truncateSpans } from "../../../../r4-console-core/src/render/index";
import { elapsedLabel, plainStatus } from "../../../../r4-console-core/src/tasks/index";
import { cancelSentence } from "../../lib/cancel-state";
import { isSessionJobRow } from "../tasks/session-job";
import { stepState } from "./dag-model";
import { type DagOptions, stampLabel } from "./render-dag";
import type { JobAttemptView, JobFact, JobView } from "./types";
import { wrapLine, wrapParts } from "./wrap";

type Rec = Record<string, unknown>;

/** At most this many trace rows are listed (the classic notice's cap). */
export const TRACES_MAX = 20;
export const NO_ATTEMPTS = "no attempt yet";
export const NO_TRACES = "no trace rows";
export const TRACES_UNREAD = "traces could not be read";
/** Under a session job's facts: it has no attempts and no traces, so the
 * page does not list two empty sections (UX review 2026-12-30, persona-12:
 * `traces could not be read` read as a failure). */
export const SESSION_JOB_NOTE = "a job the agent started in this session";
/** Where its output is, on a line of its own, the keys named as keys
 * (2026-12-31: `session · . log shows` ran a separator, a key and a verb
 * together, and wrapped to a line that began with a dot). */
export const SESSION_JOB_LOG = "press . then l to see the end of its output";

function rec(value: unknown): Rec | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : undefined;
}

function word(row: Rec, ...keys: string[]): string {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value !== "") return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

/** The local time of a wire time; the text itself when it is none. */
function stampOr(value: string, options: DagOptions): string {
  return stamp(value, options) || value;
}

/** One attempt, its times local (2026-12-25: they were raw ISO strings). */
function attemptOf(value: unknown, options: DagOptions): JobAttemptView | null {
  const row = rec(value);
  if (row === undefined) return null;
  return {
    no: word(row, "attempt_no", "attempt_id"),
    status: word(row, "status"),
    backend: word(row, "backend"),
    startedAt: stampOr(word(row, "started_at"), options),
    endedAt: stampOr(word(row, "ended_at"), options),
    detail: word(row, "detail"),
  };
}

function traceLine(value: unknown): string | null {
  const row = rec(value);
  if (row === undefined) return null;
  const step = word(row, "step_name", "step", "name") || "?";
  const ms = row.duration_ms;
  const seconds = typeof ms === "number" && Number.isFinite(ms) ? ` ${Math.round(ms / 1000)}s` : "";
  return `${step}${SEP}${plainStatus(word(row, "status")) || "?"}${seconds}`;
}

/** The trace lines of a `traces.job` reply; null when it is not one. */
function traceLines(reply: unknown): string[] | null {
  const rows = rec(reply)?.traces;
  if (!Array.isArray(rows)) return null;
  return rows
    .slice(0, TRACES_MAX)
    .map(traceLine)
    .filter((line): line is string => line !== null);
}

/** A wire time (ISO 8601) as `2026-12-04 09:00`; "" when it is none. */
function stamp(value: string, options: DagOptions): string {
  const at = Date.parse(value);
  return Number.isFinite(at) ? stampLabel(at, options.utcOffsetMin) : "";
}

function seconds(row: Rec, key: string): number | undefined {
  const value = row[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** `2/3`: attempts made of attempts allowed (`desired_max_attempts`); the
 * count alone when the row names no limit; "" with neither. */
function attemptsText(row: Rec, made: number): string {
  const max = seconds(row, "desired_max_attempts");
  if (max === undefined || max <= 0) return made > 0 ? String(made) : "";
  return `${made}/${max}`;
}

/** How long the job may still live (`remaining_alive_seconds`), else its
 * whole allowance (`ttl_seconds`). */
function lifeText(row: Rec): JobFact[] {
  const left = seconds(row, "remaining_alive_seconds");
  if (left !== undefined) return [{ label: "time left", value: elapsedLabel(left * 1000) }];
  const ttl = seconds(row, "ttl_seconds");
  return ttl === undefined ? [] : [{ label: "ttl", value: elapsedLabel(ttl * 1000) }];
}

type FactOf = (row: Rec, made: number, options: DagOptions) => JobFact[];

const fact = (label: string, value: string): JobFact[] => (value === "" ? [] : [{ label, value }]);

/** The facts of a job in reading order (WJ-08): what `DurableJobListRow`
 * carries beyond id, status and type. */
const FACTS: readonly FactOf[] = [
  (row) => fact("project", word(row, "project_id")),
  // `runs on compose`: `venue` is not a researcher's word (2026-12-30, rubric-25).
  (row) => fact("runs on", word(row, "venue")),
  (row) => fact("by", word(row, "user_id")),
  (row) => fact("priority", word(row, "priority")),
  (row, made) => fact("attempts", attemptsText(row, made)),
  (row) => fact("restart", word(row, "restart_policy")),
  (row) => lifeText(row),
  (row, _made, options) => fact("next run", stamp(word(row, "next_run_at"), options)),
  (row) => fact("children", Array.isArray(row.fan_out_child_job_ids) && row.fan_out_child_job_ids.length > 0 ? String(row.fan_out_child_job_ids.length) : ""),
  (row, _made, options) => fact("created", stamp(word(row, "created_at", "createdAt"), options)),
  (row, _made, options) => fact("updated", stamp(word(row, "updated_at", "updatedAt"), options)),
];

/** The step of a run a job carries, when its spec names one. */
function stepOf(row: Rec): string {
  const spec = rec(row.spec);
  return spec === undefined ? "" : word(spec, "step_name", "step");
}

function present<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, one]) => one !== "")) as Partial<T>;
}

/** The sentence for the reply's `cancel_state` (ADR-139 D-5); "" when the
 * reply names none (a job nobody cancelled, an older server or bridge). */
function cancelText(row: Rec): string {
  const state = word(row, "cancel_state");
  return state === "" ? "" : cancelSentence(state);
}

/** The row of a `get_job` reply when the companion's job manager answered
 * it (a job the agent started in this session: `id`, `pid`, `status`,
 * `started_at`, `log_path`, `task_description`), not the durable service
 * (`_durable_job` always answers `attempts`). */
function sessionRow(reply: unknown): Rec | undefined {
  const job = rec(rec(reply)?.job);
  return job !== undefined && isSessionJobRow(job) ? job : undefined;
}

/** `get_job` answered a job of this session: no traces are read for it. */
export function isSessionJobReply(reply: unknown): boolean {
  return sessionRow(reply) !== undefined;
}

function sessionJobView(jobId: string, row: Rec, options: DagOptions): JobView {
  const facts = [...fact("started", stamp(word(row, "started_at"), options)), ...fact("created", stamp(word(row, "created_at"), options))];
  return {
    jobId: word(row, "id", "job_id") || jobId,
    status: word(row, "status", "state"),
    type: "",
    attempts: [],
    traces: [],
    session: true,
    ...(facts.length === 0 ? {} : { facts }),
    ...present({ description: word(row, "task_description") }),
  };
}

/**
 * The job of a `get_job` reply (`{ job }`), or null when there is none.
 * `listed` is the job's row of the durable owner list when the Tasks poll
 * has it (`jobs.durable.list`: project, venue, priority, attempts allowed,
 * restart policy, time left, next run, the run it belongs to); `get_job`
 * itself answers id, status, type, project and attempts, and for a
 * cancelled job how far the cancel got (`bridge_server._durable_job`). The
 * reply's fields win.
 */
export function jobView(jobId: string, reply: unknown, traces: unknown, listed?: unknown, options: DagOptions = {}): JobView | null {
  const job = rec(rec(reply)?.job);
  if (job === undefined) return null;
  const own = sessionRow(reply);
  if (own !== undefined) return sessionJobView(jobId, own, options);
  const row: Rec = { ...rec(listed), ...job };
  const attempts = (Array.isArray(row.attempts) ? row.attempts : []).map((one) => attemptOf(one, options)).filter((one): one is JobAttemptView => one !== null);
  const facts = FACTS.flatMap((one) => one(row, attempts.length, options));
  return {
    jobId: word(row, "job_id", "id") || jobId,
    status: word(row, "status", "state"),
    type: word(row, "job_type", "type"),
    attempts,
    traces: traceLines(traces),
    ...(facts.length === 0 ? {} : { facts }),
    ...present({ executionId: word(row, "execution_id"), step: stepOf(row), reason: word(row, "terminal_reason", "terminalReason", "state_reason", "stateReason"), cancel: cancelText(row) }),
  };
}

/** `2026-12-04 09:00 → 09:40`; the end keeps its date on another day. */
function attemptTime({ startedAt, endedAt }: JobAttemptView): string {
  const day = startedAt.slice(0, "2026-12-04 ".length);
  const end = day !== "" && endedAt.startsWith(day) ? endedAt.slice(day.length) : endedAt;
  return [startedAt, end].filter((one) => one !== "").join(" → ");
}

function attemptSpans(attempt: JobAttemptView, options: GlyphOptions): Line["spans"] {
  const state = stepState(attempt.status);
  const tail = [attempt.backend, attemptTime(attempt), attempt.detail].filter((one) => one !== "").join(SEP);
  return [
    span(`${stateGlyph(state, options)} `, state),
    span(`attempt ${attempt.no || "?"}`, "bold"),
    span(SEP),
    span(plainStatus(attempt.status) || "?"),
    ...(tail === "" ? [] : [span(`${SEP}${tail}`, "dim")]),
  ];
}

/** A wrapped attempt or trace row continues under its words. */
const ROW_HANG = 4;
function sectionLines(title: string, rows: readonly Line[], empty: string, w: number): Line[] {
  const body = rows.length > 0 ? rows : [{ spans: [span(`  ${empty}`, "dim")] }];
  return [{ spans: [] }, { spans: truncateSpans([span(title, "bold")], w) }, ...body];
}

/** `project fx · runs on fx-hpc · attempts 1/3 · …`, dim; a row breaks
 * between two facts. */
function factLines(facts: readonly JobFact[] | undefined, w: number): Line[] {
  if (facts === undefined || facts.length === 0) return [];
  return wrapParts(facts.map((one) => [span(`${one.label} ${one.value}`, "dim")]), w, span(SEP, "dim"));
}

/** `of run <id> · step <name>`: what the job belongs to (`graph` in the `.` menu opens it). */
function ownerLines(job: JobView, w: number): Line[] {
  if (job.executionId === undefined) return [];
  const step = job.step === undefined ? [] : [span(`step ${job.step}`, "dim")];
  return wrapParts([[span(`of run ${job.executionId}`, "dim")], step], w, span(SEP, "dim"));
}

/** A job of this session: the head, what it was started for, when, and
 * where its output is. No attempts and no traces sections: it has none. */
function sessionJobLines(job: JobView, head: Line[], w: number): Line[] {
  const what = job.description === undefined ? [] : wrapLine([span(job.description)], w);
  const note = [SESSION_JOB_NOTE, SESSION_JOB_LOG].flatMap((text) => wrapLine([span(text, "dim")], w));
  return [...head, ...what, ...factLines(job.facts, w), { spans: [] }, ...note];
}

/** The job as display lines `width` columns wide: the head (id, status,
 * type), how far its cancel got (2026-12-31), why it is in its state, its facts (WJ-08, 2026-12-24), the run it
 * belongs to, the attempts, then the traces. A row wider than `width` wraps
 * (2026-12-24: an attempt's backend, times and exit reason were cut). */
export function jobLines(job: JobView, width: number, options: GlyphOptions = {}): Line[] {
  const w = Math.max(1, Math.floor(width));
  const state = stepState(job.status);
  const head = [[span(job.jobId, "bold")], [span(plainStatus(job.status) || "?", state)], job.type === "" ? [] : [span(job.type, "dim")]];
  if (job.session === true) return sessionJobLines(job, wrapParts(head, w, span(SEP)), w);
  const reason = job.reason === undefined ? [] : wrapLine([span(job.reason, state === "failed" ? "failed" : "dim")], w);
  const cancel = job.cancel === undefined ? [] : wrapLine([span(job.cancel, "dim")], w);
  const attempts = job.attempts.flatMap((attempt) => wrapLine([span("  "), ...attemptSpans(attempt, options)], w, ROW_HANG));
  const traces = (job.traces ?? []).flatMap((text) => wrapLine([span(`  ${text}`)], w, ROW_HANG));
  return [
    ...wrapParts(head, w, span(SEP)),
    ...cancel,
    ...reason,
    ...factLines(job.facts, w),
    ...ownerLines(job, w),
    ...sectionLines(`attempts (${job.attempts.length})`, attempts, NO_ATTEMPTS, w),
    ...sectionLines(`traces (${traces.length})`, traces, job.traces === null ? TRACES_UNREAD : NO_TRACES, w),
  ];
}
