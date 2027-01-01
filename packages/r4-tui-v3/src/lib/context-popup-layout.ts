/** Pure responsive rows for the graphical /context popup. */

import type { ContextRequest, ContextStatus } from "../bridge/rpc-types.gen";

export type ContextRowTone = "accent" | "dim" | "normal" | "bright" | "ok" | "warn" | "error";

export interface ContextPopupRow {
  text: string;
  tone: ContextRowTone;
}

export interface ContextGauge {
  bar: string;
  percent: number;
  used: number;
  limit: number;
}

export interface ContextPart {
  label: string;
  tokens: number;
}

export interface ContextPopupView {
  loading: boolean;
  error: string;
  data: ContextStatus | null;
}

const number = new Intl.NumberFormat("en-US");
const PART_LABEL_COLS = 15;
const SHORT_LABELS: Record<string, string> = {
  "system prompt": "system",
  instructions: "instructions",
  history: "history",
  "tool schemas": "tools",
  "turn context": "turn context",
  retrieval: "retrieval",
  "your message": "message",
};

function row(text: string, tone: ContextRowTone = "normal"): ContextPopupRow {
  return { text, tone };
}

function tokens(value: number): string {
  return number.format(value);
}

/** Compact labels are used only when the exact count cannot fit its row. */
function compactTokens(value: number): string {
  const absolute = Math.abs(value);
  if (absolute >= 1_000_000) return `${Number((value / 1_000_000).toFixed(1))}m`;
  if (absolute >= 1_000) return `${Number((value / 1_000).toFixed(1))}k`;
  return String(value);
}

/** The gauge shown by the footer; before model usage arrives, the initial estimate. */
export function contextGauge(data: ContextStatus, width = 32): ContextGauge | null {
  const used = data.current?.used_tokens ?? data.last_request?.total_tokens;
  const limit = data.current?.limit_tokens || data.last_request?.window || data.window;
  if (used === undefined || limit === null || limit <= 0 || width <= 0) return null;
  const percent = Math.round((used / limit) * 1_000) / 10;
  const filled = Math.min(width, Math.max(0, Math.round((used / limit) * width)));
  return { bar: "█".repeat(filled) + "░".repeat(width - filled), percent, used, limit };
}

/** Token rows in the same order as the textual /context breakdown. */
export function requestParts(request: ContextRequest): ContextPart[] {
  return [
    { label: "system prompt", tokens: request.system_tokens },
    { label: "instructions", tokens: request.instruction_tokens },
    { label: "history", tokens: request.history_tokens },
    { label: "tool schemas", tokens: request.tool_tokens },
    { label: "turn context", tokens: request.turn_context_tokens },
    { label: "retrieval", tokens: request.retrieval_tokens },
    { label: "your message", tokens: request.message_tokens },
  ];
}

/** One composition row's bar; its denominator is the whole request. */
export function contextPartBar(tokensUsed: number, total: number, width = 14): string {
  if (width <= 0) return "";
  const ratio = total > 0 ? Math.max(0, tokensUsed) / total : 0;
  const filled = Math.min(width, Math.round(ratio * width));
  return "█".repeat(filled) + "░".repeat(width - filled);
}

function usageLine(gauge: ContextGauge, width: number, estimated: boolean): string {
  const percent = gauge.percent.toFixed(1);
  const prefix = estimated ? "~" : "";
  const suffix = estimated ? " (estimate)" : " (latest model round)";
  if (width < 24) return `${compactTokens(gauge.used)}/${compactTokens(gauge.limit)} · ${Math.round(gauge.percent)}%`;
  if (width < 52) return `${prefix}${tokens(gauge.used)}/${tokens(gauge.limit)} · ${percent}%`;
  return `${prefix}${tokens(gauge.used)} / ${tokens(gauge.limit)} tokens · ${percent}% used${suffix}`;
}

function budgetLine(data: ContextStatus, width: number): string {
  const request = data.last_request;
  const budget = request?.budget ?? data.budget;
  const threshold = data.compaction_threshold;
  if (width < 24) return `budget ${compactTokens(budget)}${threshold === null ? "" : ` · ${Math.round(threshold * 100)}%`}`;
  const suffix = threshold === null ? "" : ` · compacts at ${Math.round(threshold * 100)}%`;
  return `R4 request budget: ${tokens(budget)} tokens${suffix}`;
}

function partNote(label: string, request: ContextRequest): string {
  if (label === "history") return ` · kept ${request.history_kept}/${request.history_total}`;
  if (label === "tool schemas") return ` · ${request.tool_schemas} sent, ${request.tool_callable} callable`;
  return "";
}

function partLine(part: ContextPart, request: ContextRequest, width: number): string {
  if (width < 36) return `${SHORT_LABELS[part.label] ?? part.label} ${tokens(part.tokens)}`;
  const barWidth = Math.max(0, Math.min(14, width - 26));
  const base = `${part.label.padEnd(PART_LABEL_COLS)}${tokens(part.tokens).padStart(7)}  ${contextPartBar(part.tokens, request.total_tokens, barWidth)}`;
  return width >= 58 ? `${base}${partNote(part.label, request)}` : base;
}

function missingGaugeRows(data: ContextStatus, width: number): ContextPopupRow[] {
  const message = data.last_request
    ? "Window unknown — turn-initial request composition follows."
    : "No model request yet — send a message, then press r.";
  const rows = [row(message, "bright")];
  if (!data.last_request && data.window !== null) {
    rows.push(row(`Model window: ${tokens(data.window)} tokens (${data.window_basis || "unknown"})`, "dim"));
  }
  if (data.budget > 0) rows.push(row(budgetLine(data, width), "dim"));
  return rows;
}

function gaugeRows(data: ContextStatus, width: number): ContextPopupRow[] {
  const gauge = contextGauge(data, Math.min(32, width));
  if (!gauge) return missingGaugeRows(data, width);
  const rows = [
    row(gauge.bar, gauge.percent >= 90 ? "error" : gauge.percent >= 65 ? "warn" : "ok"),
    row(usageLine(gauge, width, data.current === null), "bright"),
  ];
  if (width >= 45) {
    rows.push(row(`${tokens(Math.max(0, gauge.limit - gauge.used))} tokens free · window: ${data.last_request?.window_basis || data.window_basis || "unknown"}`, "dim"));
  }
  if ((data.last_request?.budget ?? data.budget) > 0) rows.push(row(budgetLine(data, width), "dim"));
  return rows;
}

function requestRows(request: ContextRequest, width: number): ContextPopupRow[] {
  const reserve = width < 45 ? `reserve ${tokens(request.reserve_tokens)}` : `Reserve: ${tokens(request.reserve_tokens)} tokens kept for the reply, not sent.`;
  return [
    row("Turn-initial request · measured composition (estimated)", "accent"),
    ...requestParts(request).map((part) => row(partLine(part, request, width))),
    row(reserve, "dim"),
  ];
}

function sessionRows(data: ContextStatus, width: number): ContextPopupRow[] {
  const rows = [
    row(width < 58 ? "Session totals · all calls" : "Session totals · all model calls, not current occupancy", "accent"),
    row(`${data.turns} turns · ${data.messages} messages`),
  ];
  if (width < 48) {
    rows.push(row(`${tokens(data.prompt_tokens)} prompt`), row(`${tokens(data.completion_tokens)} completion`), row(`${tokens(data.total_tokens)} total`));
  } else {
    rows.push(row(`${tokens(data.prompt_tokens)} prompt + ${tokens(data.completion_tokens)} completion = ${tokens(data.total_tokens)} tokens`));
  }
  return rows;
}

/** All scrollable body rows; title and key footer stay pinned by the component. */
export function contextPopupRows(popup: ContextPopupView, width: number): ContextPopupRow[] {
  const rows: ContextPopupRow[] = [];
  if (popup.loading) rows.push(row("… reading the latest snapshot (the running turn continues)", "dim"));
  if (popup.error) rows.push(row(popup.error, "error"));
  if (!popup.data) {
    if (!popup.loading && !popup.error) rows.push(row("No context snapshot is available.", "dim"));
    return rows;
  }
  return [
    ...rows,
    ...gaugeRows(popup.data, width),
    ...(popup.data.last_request ? requestRows(popup.data.last_request, width) : []),
    ...sessionRows(popup.data, width),
  ];
}

export function contextPopupFooter(width: number): string {
  if (width < 22) return "r · ↑↓ · Esc/q";
  if (width < 45) return "r · ↑↓ · Esc/q close";
  if (width < 70) return "r refresh · ↑↓ scroll · Esc/q close";
  return "r refresh · ↑↓ scroll · Esc/q close · the running turn keeps going";
}
