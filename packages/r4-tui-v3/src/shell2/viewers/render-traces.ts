/**
 * The traces viewer (lane runs, 2026-12-24; audit WJ-01, WORK-2, keys C23):
 * the execution traces of a workflow run (`traces.execution`), of one step
 * of it, or of a job (`traces.job`). The classic shell showed them as a
 * notice of at most 20 lines `icon step · status Ns` (`lib/traces-notice.ts`);
 * the next shell offered the verb and answered with a toast. Pure: the
 * reply in, the view out; the view in, lines out. The reply comes off the
 * wire (`TraceRow` in `bridge/rpc-types.gen.ts`): every field is checked,
 * and `frame.ts` cleans the texts before they are drawn.
 */

import { type GlyphOptions, type Line, SEP, type Span, type StateKey, pad, span, spansWidth, stateGlyph } from "../../../../r4-console-core/src/render/index";
import { elapsedLabel, plainStatus } from "../../../../r4-console-core/src/tasks/index";
import { stepState } from "./dag-model";
import { wrapLine, wrapParts } from "./wrap";

type Rec = Record<string, unknown>;

/** At most this many trace rows are drawn; the rest are counted. */
export const TRACES_SHOWN_MAX = 200;
/** From this width a trace's detail is beside its step name. */
export const TRACES_WIDE_FROM = 100;
const INDENT = 4;
const NAME_COLUMN_MAX = 36;

export interface TraceView {
  step: string;
  /** `tool`, `llm`, …; "" when the row has none. */
  type: string;
  status: string;
  /** Whole seconds from start to end (`duration_ms` when the row has it). */
  seconds?: number;
  /** 0 to 100, only while the row is not at its end. */
  percent?: number;
  tools: number;
  artifacts: number;
  retrievals: number;
  /** The model the step called; "" when it names none. */
  model: string;
  jobId: string;
  attempt: string;
  traceId: string;
  error: string;
}

export interface TracesView {
  /** What the rows belong to, in words: `run <id>`, `step <name>`, `job <id>`. */
  of: string;
  rows: readonly TraceView[];
  /** Rows the reply has for this view (the server's `count` when larger). */
  total: number;
}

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

function size(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

/** Whole seconds a row took: `duration_ms`, else its start to its end. */
function secondsOf(row: Rec): number | undefined {
  const ms = row.duration_ms;
  if (typeof ms === "number" && Number.isFinite(ms) && ms >= 0) return Math.round(ms / 1000);
  const start = Date.parse(word(row, "started_at"));
  const end = Date.parse(word(row, "finished_at"));
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? Math.round((end - start) / 1000) : undefined;
}

/** A 0..1 progress as a whole percent, only when it says something. */
function percentOf(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value >= 1) return undefined;
  return Math.round(value * 100);
}

function modelOf(row: Rec): string {
  const model = rec(row.model_ref);
  return model === undefined ? "" : word(model, "model", "model_id", "name", "id");
}

function traceOf(value: unknown): TraceView | null {
  const row = rec(value);
  if (row === undefined) return null;
  const trace: TraceView = {
    step: word(row, "step_name", "step", "name") || "?",
    type: word(row, "step_type"),
    status: word(row, "status") || "?",
    tools: size(row.tool_calls),
    artifacts: size(row.artifact_refs),
    retrievals: size(row.retrieval_refs),
    model: modelOf(row),
    jobId: word(row, "job_id"),
    attempt: word(row, "attempt_id"),
    traceId: word(row, "trace_id"),
    error: word(row, "error"),
  };
  const seconds = secondsOf(row);
  const percent = percentOf(row.progress);
  return { ...trace, ...(seconds === undefined ? {} : { seconds }), ...(percent === undefined ? {} : { percent }) };
}

/** The traces of a `traces.execution` or `traces.job` reply; null when the
 * reply is not one. `step`: only the rows of that step. */
export function tracesView(reply: unknown, of: string, step?: string): TracesView | null {
  const record = rec(reply);
  if (record === undefined || !Array.isArray(record.traces)) return null;
  const all = record.traces.map(traceOf).filter((one): one is TraceView => one !== null);
  const rows = step === undefined ? all : all.filter((one) => one.step === step);
  const count = typeof record.count === "number" && step === undefined ? record.count : 0;
  return { of, rows: rows.slice(0, TRACES_SHOWN_MAX), total: Math.max(rows.length, count) };
}

/** A row has not ended: the viewer reads the traces again while one has. */
export function tracesLive(view: TracesView): boolean {
  return view.rows.some((row) => {
    const state = stepState(row.status);
    return state === "running" || state === "needsYou" || (state === "waiting" && row.status !== "?");
  });
}

export const NO_TRACES_FOR = "no trace rows for";

const COUNT_ORDER: readonly StateKey[] = ["done", "running", "needsYou", "failed", "waiting", "blocked", "stopped"];

function plural(n: number, noun: string): string {
  return n === 0 ? "" : `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/** `4 trace rows · ✓ 3 ✗ 1`. */
function summaryLines(view: TracesView, w: number, options: GlyphOptions): Line[] {
  const states = view.rows.map((row) => stepState(row.status));
  const counted = COUNT_ORDER.map((state) => [state, states.filter((one) => one === state).length] as const).filter(([, n]) => n > 0);
  const buckets = counted.map(([state, n], index) => span(`${index === 0 ? "" : " "}${stateGlyph(state, options)} ${n}`, state));
  const more = view.total > view.rows.length ? `${view.rows.length} shown` : "";
  const parts = [[span(`${plural(view.total, "trace row")} of ${view.of}`, "bold")], buckets, more === "" ? [] : [span(more, "dim")]];
  return wrapParts(parts, w, span(SEP, "dim"));
}

function nameSpans(trace: TraceView, options: GlyphOptions): Span[] {
  const state = stepState(trace.status);
  return [span(stateGlyph(state, options), state), span(` ${trace.step}`), ...(trace.type === "" ? [] : [span(` (${trace.type})`, "dim")])];
}

/** `failed · 3s · 40% · 2 tool calls · 1 artifact`. */
function detailText(trace: TraceView): string {
  const parts = [
    plainStatus(trace.status),
    trace.seconds === undefined ? "" : elapsedLabel(trace.seconds * 1000),
    trace.percent === undefined ? "" : `${trace.percent}%`,
    plural(trace.tools, "tool call"),
    plural(trace.artifacts, "artifact"),
    plural(trace.retrievals, "retrieval"),
  ];
  return parts.filter((part) => part !== "").join(SEP);
}

/** `model fx-model · job 4711 · attempt a-1 · trace tr-0001`. */
function refText(trace: TraceView): string {
  const pair = (label: string, value: string): string => (value === "" ? "" : `${label} ${value}`);
  return [pair("model", trace.model), pair("job", trace.jobId), pair("attempt", trace.attempt), pair("trace", trace.traceId)].filter((part) => part !== "").join(SEP);
}

function under(text: string, w: number, indent: number, style: "dim" | "failed"): Line[] {
  return text === "" ? [] : wrapLine([pad(indent), span(text.replace(/\s+/gu, " ").trim(), style)], w, indent);
}

function traceLines(trace: TraceView, w: number, column: number, options: GlyphOptions): Line[] {
  const name = nameSpans(trace, options);
  const failed = stepState(trace.status) === "failed";
  if (w < TRACES_WIDE_FROM) {
    return [...wrapLine(name, w), ...under(detailText(trace), w, INDENT, failed ? "failed" : "dim"), ...under(refText(trace), w, INDENT, "dim"), ...under(trace.error, w, INDENT, "failed")];
  }
  const head = [...name, pad(Math.max(2, column - spansWidth(name))), span(detailText(trace), failed ? "failed" : "dim")];
  return [...wrapLine(head, w, column), ...under(refText(trace), w, column, "dim"), ...under(trace.error, w, column, "failed")];
}

/** The traces as display lines `width` columns wide: the summary, an empty
 * line, then per trace its step (state glyph, type), its status and
 * numbers, what it refers to, and its error. A view without rows says so. */
export function tracesLines(view: TracesView, width: number, options: GlyphOptions = {}): Line[] {
  const w = Math.max(1, Math.floor(width));
  if (view.rows.length === 0) return wrapLine([span(`${NO_TRACES_FOR} ${view.of}`, "dim")], w);
  const widest = Math.max(0, ...view.rows.map((row) => spansWidth(nameSpans(row, options))));
  const column = Math.min(NAME_COLUMN_MAX, widest + 2);
  return [...summaryLines(view, w, options), { spans: [] }, ...view.rows.flatMap((row) => traceLines(row, w, column, options))];
}
