/**
 * /evidence slash family (sweep batch 3, 2026-09-27): the V-07 evidence
 * plane (claims, retractions, negative results) — caller-scoped rows.
 * Bridge verbs evidence.list, evidence.search, and evidence.get.
 */

import { getCompanionBridge } from "../bridge";
import { bridgeErrorHint } from "../bridge/jsonl-client";
import type { RpcRail } from "../bridge/rpc";
import { actions } from "../stores";
import { isOfflineBackend } from "../lib/console-mode";

export type EvidenceDispatchResult = { kind: "handled" };

// UMRS evidence._to_response: evidence_id, claim_id, content, citation, …
// (no id/claim keys — every row printed "?" and only the claim id; TUI audit
// 2026-10-17). The old keys stay as fallbacks.
interface EvidenceRow {
  evidence_id?: string;
  id?: string;
  claim_id?: string;
  claim?: string;
  content?: string;
  citation?: string;
  status?: string;
  source_type?: string;
  created_at?: string;
}

function _rowText(row: EvidenceRow): string {
  return row.content || row.citation || row.claim || row.claim_id || "?";
}

function _rowLine(row: EvidenceRow): string {
  // Full id (evd-<12 hex>): a cut one cannot be pasted into a retract.
  const id = row.evidence_id ?? row.id ?? "?";
  const claim = _rowText(row).replace(/\s+/g, " ").slice(0, 72);
  const bits = [`  ${id}`, row.status ?? "?", claim];
  if (row.source_type) bits.push(`[${row.source_type}]`);
  return bits.join(" · ");
}

function _searchRowText(row: EvidenceRow): string {
  const id = row.evidence_id ?? row.id ?? "?";
  const lines = [`  ${id} · ${row.status ?? "?"}`];
  const claim = row.claim ?? row.claim_id;
  if (claim) lines.push(`    claim: ${claim}`);
  if (row.content) lines.push(`    content: ${row.content}`);
  if (!claim && !row.content) lines.push(`    ${_rowText(row)}`);
  return lines.join("\n");
}

function _evidenceError(err: unknown): void {
  // The server's remedy rides on its own line (signed out: "/connect …").
  const hint = bridgeErrorHint(err);
  actions.sendSystemNotice(
    `evidence failed: ${err instanceof Error ? err.message : String(err)}${hint ? `\n  → ${hint}` : ""}`,
  );
}

function _subcommandArgument(input: string, verb: "search" | "get"): string | null {
  const match = new RegExp(`^${verb}(?:\\s+|$)`).exec(input);
  return match ? input.slice(match[0].length).trim() : null;
}

async function _searchEvidence(bridge: RpcRail, query: string): Promise<void> {
  const out = (await bridge.request(
    "evidence.search",
    { query, limit: 30 },
    15_000,
  )) as { evidence?: EvidenceRow[]; count?: number };
  const rows = Array.isArray(out.evidence) ? out.evidence : [];
  if (rows.length === 0) {
    actions.sendSystemNotice(
      `evidence search: no rows match "${query}" — plane is honest, never sampled`,
    );
    return;
  }
  actions.sendSystemNotice(
    `evidence search "${query}" (${out.count ?? rows.length}):\n${rows
      .slice(0, 30)
      .map(_searchRowText)
      .join("\n")}`,
  );
}

async function _getEvidence(bridge: RpcRail, evidenceId: string): Promise<void> {
  const record = (await bridge.request(
    "evidence.get",
    { evidence_id: evidenceId },
    15_000,
  )) as EvidenceRow;
  actions.sendSystemNotice(`evidence ${evidenceId}:\n${JSON.stringify(record, null, 2)}`);
}

async function _listEvidence(bridge: RpcRail, status?: string): Promise<void> {
  const out = (await bridge.request(
    "evidence.list",
    status ? { status, limit: 30 } : { limit: 30 },
    15_000,
  )) as { evidence?: EvidenceRow[]; count?: number };
  const rows = Array.isArray(out.evidence) ? out.evidence : [];
  if (rows.length === 0) {
    actions.sendSystemNotice(
      status
        ? `evidence: no rows with status "${status}" — plane is honest, never sampled`
        : "evidence: no rows yet — claims land here as the loop produces them",
    );
    return;
  }
  actions.sendSystemNotice(
    `evidence (${out.count ?? rows.length}):\n${rows.slice(0, 30).map(_rowLine).join("\n")}`,
  );
}

export async function handleEvidenceCommand(args: string): Promise<EvidenceDispatchResult> {
  const input = args.trim();
  const query = _subcommandArgument(input, "search");
  const evidenceId = _subcommandArgument(input, "get");
  if (query === "") {
    actions.sendSystemNotice("usage: /evidence search <query>");
    return { kind: "handled" };
  }
  if (evidenceId === "") {
    actions.sendSystemNotice("usage: /evidence get <evidence-id>");
    return { kind: "handled" };
  }
  if (isOfflineBackend()) {
    actions.sendSystemNotice("evidence: requires a live backend");
    return { kind: "handled" };
  }
  const bridge = getCompanionBridge();
  try {
    if (query !== null) {
      await _searchEvidence(bridge, query);
      return { kind: "handled" };
    }
    if (evidenceId !== null) {
      await _getEvidence(bridge, evidenceId);
      return { kind: "handled" };
    }
    await _listEvidence(bridge, input || undefined);
  } catch (err) {
    _evidenceError(err);
  }
  return { kind: "handled" };
}
