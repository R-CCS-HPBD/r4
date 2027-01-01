/**
 * Platform health summary for /health slash command.
 */

import { activeTab, workspace } from "../stores";
import { demoHealthLines as demoNextStepLines } from "./demo-label";
import { demoReason } from "./console-mode";
import { accountSentence, type IdentityFacts } from "./identity-words";
import { fetchSources, type SourceRow } from "./sources";
import {
  healthState,
  probeSources,
  sourceBadge,
  type SourceHealth,
  type SourceLike,
} from "./source-health";

/** Public sources are provisioned outside UMRS — the /health report must
 * say whether they answer, not leave silent failures to chat time. */
function publicSources(rows: SourceRow[]): SourceRow[] {
  return rows.filter((row) => row.kind !== "platform");
}

function toSourceLike(row: SourceRow): SourceLike {
  return {
    name: row.name,
    kind: row.kind,
    url: row.url,
    api_key: row.has_api_key,
    provider: row.provider ?? null,
  };
}

/** Render the source availability section (pure — testable). */
export function formatSourceHealthLines(
  rows: SourceRow[],
  health: SourceHealth[],
): string[] {
  const publics = publicSources(rows);
  if (publics.length === 0) return [];
  const byName = new Map(health.map((h) => [h.source, h]));
  const okCount = publics.filter((row) => byName.get(row.name)?.ok).length;
  // G8: a keyed public source is not probed by the console (the key stays
  // with r4) — say so instead of counting it as down.
  const unknown = publics.filter((row) => {
    const h = byName.get(row.name);
    return h !== undefined && healthState(h) === "unknown";
  }).length;
  const unknownNote = unknown > 0 ? ` · ${unknown} unknown (key stays with r4)` : "";
  const lines = [`Sources (public): ${okCount}/${publics.length} available${unknownNote}`];
  for (const row of publics) {
    const h = byName.get(row.name);
    const glyph = sourceBadge(h).glyph;
    const detail = h ? h.detail : "not probed";
    const active = row.active ? " (active)" : "";
    lines.push(`  ${glyph} ${row.name}${active} — ${detail}`);
  }
  return lines;
}

/** Probe public sources (bounded: 5s per source, parallel). Never throws. */
export async function sourceAvailabilityLines(
  fetchRows: typeof fetchSources = fetchSources,
  prober: typeof probeSources = probeSources,
): Promise<string[]> {
  let rows: SourceRow[] = [];
  try {
    rows = await fetchRows();
  } catch {
    return [];
  }
  const publics = publicSources(rows);
  if (publics.length === 0) return [];
  const health = await prober(publics.map(toSourceLike));
  return formatSourceHealthLines(rows, health);
}

/** Who is signed in on the active tab (the status bar's facts). */
function healthIdentity(): IdentityFacts {
  const tab = activeTab();
  return {
    username: workspace.identityUsername,
    project: tab.identityProjectId,
    credential: tab.identityCredential,
    profile: tab.identityProfile,
  };
}

function endpointLine(label: string): string[] {
  if (workspace.endpoints.length === 0) return [];
  const ready = workspace.endpoints.filter((e) => e.status === "ready").length;
  return [`${label}: ${ready}/${workspace.endpoints.length} ready`];
}

/** The demo adapter: nothing is connected and no check is run (its
 * "connected" and "Platform check: good" were a fixture's answers, UX
 * review 2026-12-30, tui-classic-rubric-07). */
function demoHealthLines(): string[] {
  return [
    "Gateway, UMRS, HPC: not connected (sample data)",
    ...endpointLine("Sample endpoints"),
    ...demoNextStepLines(demoReason()),
  ];
}

async function liveHealthLines(): Promise<string[]> {
  const conn = workspace.connection;
  const lines = [
    `Gateway: ${conn.gateway} | UMRS: ${conn.umrs} | HPC: ${conn.hpc}`,
    `Account: ${accountSentence(healthIdentity())}`,
    ...endpointLine("Endpoints"),
    // Public-source availability: the endpoint list covers UMRS-managed
    // endpoints only; a dead public source must surface here too.
    ...(await sourceAvailabilityLines()),
  ];
  if (workspace.platform) lines.push(`Platform check: ${await workspace.platform.healthCheck()}`);
  if (workspace.backendError) lines.push(`Backend note: ${workspace.backendError}`);
  return lines;
}

export async function buildHealthReportLines(): Promise<string[]> {
  const demo = workspace.demoMode;
  const head = `Backend: ${workspace.dataSource?.name ?? "—"} (${demo ? "demo/offline" : "live"})`;
  return [head, ...(demo ? demoHealthLines() : await liveHealthLines())];
}
