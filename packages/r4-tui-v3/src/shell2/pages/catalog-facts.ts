/**
 * What the Catalog page says above and below its assets (2026-12-25,
 * knowledge C4, C5): the inventory (`catalog_stats`), whether its records
 * agree (`catalog_consistency`, asked only when the person opens the row:
 * the server scans the whole project for it), and the registered scientific
 * catalogs (`scientific_catalogs`, the rows of `r4 catalog list`).
 *
 * Pure: replies in, rows and document lines out.
 */

import { type StateKey, plural } from "../../../../r4-console-core/src/render/index";
import { mapCatalogStats, mapReconcileReport } from "../../adapters/science-mappers";
import type { ReconcileReport } from "../../types/science";
import { type Rec, day, fieldsLines, headingLine, join, proseLines, rec, rowsUnder, text } from "./read";
import type { DocLine, PickerItem } from "./types";

/** One beside-read: not asked, answered, or failed with why. */
export type Side = { kind: "asking" } | { kind: "failed"; why: string } | { kind: "read"; reply: unknown };

export interface CatalogFacts {
  stats: Side;
  registered: Side;
  /** The last consistency report; null: not checked. */
  consistency: ReconcileReport | null;
}

export const NO_FACTS: CatalogFacts = { stats: { kind: "asking" }, registered: { kind: "asking" }, consistency: null };
export const CONSISTENCY_ID = "inventory:consistency";
export const CONSISTENCY_TIMEOUT_MS = 120_000;
/** Documents the report names (the bridge's cap). The server lists them by
 * state, the complete ones first: with fewer, the broken ones are cut. */
export const CONSISTENCY_SAMPLE = 500;
export const NOT_CHECKED = "not checked: enter compares the catalog, documents and vectors";

const lead = (id: string, title: string, detail: string, more: Partial<PickerItem> = {}): PickerItem => ({ id: `inventory:${id}`, group: "inventory", title, detail, right: "", lead: true, enterable: false, wrap: true, ...more });

function counts(map: Readonly<Record<string, number>>): string {
  return join(Object.entries(map).sort((a, b) => b[1] - a[1]).map(([name, n]) => `${n} ${text(name)}`));
}

function known(n: number | null | undefined, one: string): string {
  return n === null || n === undefined ? "" : plural(n, one, `${one}s`);
}

function sideRow(id: string, title: string, side: Side): PickerItem | null {
  if (side.kind === "asking") return lead(id, title, "asking…", { state: "waiting" });
  return side.kind === "failed" ? lead(id, title, `not known: ${side.why}`, { state: "failed" }) : null;
}

function statRows(side: Side): PickerItem[] {
  const pending = sideRow("assets", "assets", side);
  if (pending !== null || side.kind !== "read") return pending === null ? [] : [pending];
  const reply = rec(side.reply);
  const stats = mapCatalogStats(reply);
  // A count the server did not send is not drawn as 0.
  const total = typeof reply.object_count === "number" ? `${stats.objectCount} in all` : "";
  const rows: Array<readonly [string, string, string]> = [
    ["assets", "assets", join([total, counts(stats.states)])],
    ["kinds", "kinds", counts(stats.modalities)],
    ["linked", "built from", join([known(stats.canonicalDocuments, "document"), known(stats.chunkNodes, "chunk"), known(stats.vectorRows, "vector")])],
  ];
  return rows.filter(([, , words]) => words !== "").map(([id, title, words]) => lead(id, title, words));
}

/** Every state of the reconciler that is not whole, and loose rows. */
function troubles(report: ReconcileReport): number {
  return report.counts.PARTIAL + report.counts.ORPHANED + report.orphanedVectorRows + report.orphanedChunkNodes;
}

/** `12 complete · 3 waiting for vectors · 1 partly written · 2 orphaned`. */
export function consistencyWords(report: ReconcileReport): string {
  const c = report.counts;
  const loose = report.orphanedVectorRows + report.orphanedChunkNodes;
  const part = (n: number, words: string): string => (n === 0 ? "" : `${n} ${words}`);
  return join([`${c.COMPLETE} complete`, part(c.EMBEDDING_PENDING, "waiting for vectors"), part(c.PARTIAL, "partly written"), part(c.ORPHANED, "orphaned"), part(loose, "loose rows")]);
}

function consistencyState(report: ReconcileReport): StateKey {
  if (!report.catalogueAvailable) return "waiting";
  return troubles(report) > 0 ? "failed" : "done";
}

function consistencyRow(report: ReconcileReport | null): PickerItem {
  const base = { enterable: true };
  if (report === null) return lead("consistency", "consistency", NOT_CHECKED, base);
  return lead("consistency", "consistency", consistencyWords(report), { ...base, state: consistencyState(report) });
}

function registeredRows(side: Side): PickerItem[] {
  if (side.kind !== "read") return [];
  const seen = new Set<string>();
  return rowsUnder(side.reply, "catalogs")
    .map((row): PickerItem => ({ id: `registered:${text(row.catalog_id)}`, group: "registered", title: text(row.name) || text(row.catalog_id), detail: text(row.change_note), right: join([text(row.version) === "" ? "" : `v${text(row.version).replace(/^v/u, "")}`, text(row.licence)]) }))
    .filter((row) => row.id !== "registered:" && !seen.has(row.id) && seen.add(row.id) !== undefined);
}

function registeredLine(side: Side, n: number): PickerItem {
  return sideRow("registered", "registered", side) ?? lead("registered", "registered", n === 0 ? "no catalog" : `${plural(n, "catalog", "catalogs")}, below the assets (end)`);
}

/** The rows above the assets, and the registered catalogs after them. */
export function catalogFactItems(facts: CatalogFacts): { above: PickerItem[]; below: PickerItem[] } {
  const below = registeredRows(facts.registered);
  return { above: [...statRows(facts.stats), consistencyRow(facts.consistency), registeredLine(facts.registered, below.length)], below };
}

// ── the consistency page ───────────────────────────────────────────────────

const STATES: Readonly<Record<string, readonly [string, string]>> = {
  COMPLETE: ["complete", "catalog entry, document and vectors are all there"],
  EMBEDDING_PENDING: ["waiting", "the document is there, its vectors are not yet: no error"],
  PARTIAL: ["part written", "one of the three was written and another was not"],
  ORPHANED: ["orphaned", "a record points to something that is gone"],
};

function assetLines(report: ReconcileReport, width: number): DocLine[] {
  const rows = report.assets.filter((one) => one.state !== "COMPLETE");
  const wrong = report.counts.EMBEDDING_PENDING + report.counts.PARTIAL + report.counts.ORPHANED;
  const rest = wrong <= rows.length ? [] : proseLines(`${wrong - rows.length} more are not in the ${report.assetsSampled} documents the server listed`, width, "dim");
  if (rows.length === 0) return rest;
  const line = (one: (typeof rows)[number]): DocLine[] => fieldsLines([[STATES[one.state]?.[0] ?? text(one.state), join([text(one.documentId), ...one.reasons.map((why) => text(why))])]], width);
  return [[], headingLine("Not complete"), ...rows.flatMap(line), ...rest];
}

export function consistencyLines(report: ReconcileReport, width: number): DocLine[] {
  const c = report.counts as Readonly<Record<string, number>>;
  const loose: Array<readonly [string, string]> = [
    ["loose vectors", report.orphanedVectorRows === 0 ? "" : String(report.orphanedVectorRows)],
    ["loose chunks", report.orphanedChunkNodes === 0 ? "" : String(report.orphanedChunkNodes)],
  ];
  return [
    headingLine(consistencyWords(report)),
    ...(report.catalogueAvailable ? [] : proseLines("the catalog itself did not answer: entries could not be compared", width, "failed")),
    ...fieldsLines([...Object.entries(STATES).map(([state, [word, means]]) => [word, `${c[state] ?? 0} · ${means}`] as const), ...loose], width),
    ...assetLines(report, width),
  ];
}

export function reportOf(reply: unknown): ReconcileReport {
  return mapReconcileReport(rec(reply));
}

// ── a registered catalog ───────────────────────────────────────────────────

/** `registered:<id>` → the id, or null. */
export function registeredOf(rowId: string): string | null {
  return rowId.startsWith("registered:") ? rowId.slice("registered:".length) : null;
}

function names(value: unknown): string {
  if (!Array.isArray(value)) return "";
  return value.length === 0 ? "none" : value.map((one) => text(one)).join(", ");
}

export function registeredLines(side: Side, id: string, width: number): DocLine[] | null {
  const row: Rec | undefined = side.kind === "read" ? rowsUnder(side.reply, "catalogs").find((one) => text(one.catalog_id) === id) : undefined;
  if (row === undefined) return null;
  return [
    headingLine(text(row.name) || id),
    ...fieldsLines(
      [
        ["id", id],
        ["version", text(row.version)],
        ["licence", text(row.licence)],
        ["status", text(row.status)],
        ["changed", text(row.change_note)],
        ["created", day(row.created_at)],
        ["graphs", names(row.member_graph_ids)],
        ["skills", names(row.skill_ids)],
        ["mcp servers", names(row.mcp_server_ids)],
        ["embeddings", names(row.embedding_model_ids)],
      ],
      width,
    ),
  ];
}
