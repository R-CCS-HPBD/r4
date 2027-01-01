/**
 * C3: shared token/cost/context chip text — v3 port (identical rules to the
 * webview's lib/cost-chip.ts; keep in sync).
 */
import type { CostState } from "../types";

function fmtTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function fmtUsd(v: number): string {
  return v >= 1 ? v.toFixed(2) : v.toFixed(4);
}

/** "⚡ 12.3k (34% ctx) · $0.0931"; free or unpriced calls show tokens only. */
export function formatCostChip(cost: CostState): string {
  const used = cost.context_used_tokens || cost.turn_tokens || 0;
  const limit = cost.context_limit_tokens || 0;
  const pct = limit > 0 ? Math.round((used / limit) * 100) : 0;
  const costPart = cost.price_known && cost.cost_usd_turn > 0
    ? ` · $${fmtUsd(cost.cost_usd_turn)}`
    : "";
  return `⚡ ${fmtTokens(used)} (${pct}% ctx)${costPart}`;
}

/**
 * ADR-037: tool-schema context suffix — " · tools ~3.1k" when the latest
 * selection record reports an after-estimate, "" otherwise. Honesty rule:
 * absence of a record means absence of the suffix, never a 0.
 */
export function formatToolSchemaSuffix(schemaTokensAfter: number | undefined): string {
  if (!schemaTokensAfter || schemaTokensAfter <= 0) return "";
  return ` · tools ~${fmtTokens(schemaTokensAfter)}`;
}

interface ChipSelectionRecord {
  wire_tool_tokens?: number;
  schema_tokens_estimate?: { after?: number };
}

/** The chip's tool-schema tokens for a selection record: the WIRE measure
 *  (what the request carried) when the companion reports it, else the
 *  after-estimate (tutorial dry run 2026-11-23: the after-estimate covers the
 *  permitted subset only and read ~4.1k while ~18.6k went on the wire). */
export function chipToolSchemaTokens(record: ChipSelectionRecord | null | undefined): number | undefined {
  if (!record) return undefined;
  const wire = record.wire_tool_tokens;
  if (typeof wire === "number" && wire > 0) return wire;
  return record.schema_tokens_estimate?.after;
}

/** Client-measured time-to-first-token suffix for the turn chip ("" when absent). */
export function formatTtftSuffix(ttftMs: number | null | undefined): string {
  if (ttftMs == null || !Number.isFinite(ttftMs) || ttftMs < 0) return "";
  // Seconds, in words: "ttft 155ms" was an abbreviation with no legend
  // (UX review 2026-12-30, tui-classic-rubric-25).
  return ` · first words after ${(ttftMs / 1000).toFixed(1)} s`;
}
