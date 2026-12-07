/**
 * The job viewer (shell2 parity J2, 2026-12-04): a durable job's status,
 * its attempts timeline (`get_job`, the classic `/job <id>` overlay's
 * "attempt timeline") and its execution traces (`traces.job`, the classic
 * Work pane's `t`). Pure: replies in, lines out. The replies come off the
 * wire: every field is checked; text is cleaned by `frame.ts` before it is
 * drawn (`cleanJob`).
 */

import { type GlyphOptions, type Line, SEP, span, stateGlyph, truncateSpans } from "../../../../r4-console-core/src/render/index";
import { stepState } from "./dag-model";
import type { JobAttemptView, JobView } from "./types";

type Rec = Record<string, unknown>;

/** At most this many trace rows are listed (the classic notice's cap). */
export const TRACES_MAX = 20;
export const NO_ATTEMPTS = "no attempt yet";
export const NO_TRACES = "no trace rows";
export const TRACES_UNREAD = "traces could not be read";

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

function attemptOf(value: unknown): JobAttemptView | null {
  const row = rec(value);
  if (row === undefined) return null;
  return {
    no: word(row, "attempt_no", "attempt_id"),
    status: word(row, "status"),
    backend: word(row, "backend"),
    startedAt: word(row, "started_at"),
    endedAt: word(row, "ended_at"),
    detail: word(row, "detail"),
  };
}

function traceLine(value: unknown): string | null {
  const row = rec(value);
  if (row === undefined) return null;
  const step = word(row, "step_name", "step", "name") || "?";
  const ms = row.duration_ms;
  const seconds = typeof ms === "number" && Number.isFinite(ms) ? ` ${Math.round(ms / 1000)}s` : "";
  return `${step}${SEP}${word(row, "status") || "?"}${seconds}`;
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

/** The job of a `get_job` reply (`{ job }`), or null when there is none. */
export function jobView(jobId: string, reply: unknown, traces: unknown): JobView | null {
  const job = rec(rec(reply)?.job);
  if (job === undefined) return null;
  const attempts = Array.isArray(job.attempts) ? job.attempts : [];
  return {
    jobId: word(job, "job_id", "id") || jobId,
    status: word(job, "status", "state"),
    type: word(job, "job_type", "type"),
    attempts: attempts.map(attemptOf).filter((one): one is JobAttemptView => one !== null),
    traces: traceLines(traces),
  };
}

function attemptSpans(attempt: JobAttemptView, options: GlyphOptions): Line["spans"] {
  const state = stepState(attempt.status);
  const when = [attempt.startedAt, attempt.endedAt].filter((one) => one !== "").join(" → ");
  const tail = [attempt.backend, when, attempt.detail].filter((one) => one !== "").join(SEP);
  return [
    span(`${stateGlyph(state, options)} `, state),
    span(`attempt ${attempt.no || "?"}`, "bold"),
    span(`${SEP}${attempt.status || "?"}`),
    ...(tail === "" ? [] : [span(`${SEP}${tail}`, "dim")]),
  ];
}

function sectionLines(title: string, rows: readonly Line[], empty: string, w: number): Line[] {
  const body = rows.length > 0 ? rows : [{ spans: [span(`  ${empty}`, "dim")] }];
  return [{ spans: [] }, { spans: truncateSpans([span(title, "bold")], w) }, ...body];
}

/** The job as display lines `width` columns wide: the head (id, status,
 * type), the attempts, then the traces. */
export function jobLines(job: JobView, width: number, options: GlyphOptions = {}): Line[] {
  const w = Math.max(1, Math.floor(width));
  const state = stepState(job.status);
  const head = [span(job.jobId, "bold"), span(`${SEP}${job.status || "?"}`, state), ...(job.type === "" ? [] : [span(`${SEP}${job.type}`, "dim")])];
  const attempts = job.attempts.map((attempt) => ({ spans: truncateSpans([span("  "), ...attemptSpans(attempt, options)], w) }));
  const traces = (job.traces ?? []).map((text) => ({ spans: truncateSpans([span(`  ${text}`)], w) }));
  return [
    { spans: truncateSpans(head, w) },
    ...sectionLines(`attempts (${job.attempts.length})`, attempts, NO_ATTEMPTS, w),
    ...sectionLines(`traces (${traces.length})`, traces, job.traces === null ? TRACES_UNREAD : NO_TRACES, w),
  ];
}
