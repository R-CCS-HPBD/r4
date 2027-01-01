/**
 * The science catalog page (audits C1, C2, C3, slash A28; 2026-12-24): the
 * project's catalog assets from the bridge's `catalog_search {q, limit}`
 * (it exists; the Library's README said it did not). An empty query lists
 * the ready and the pending assets; words search on the server. Enter on a
 * row opens its detail. Before, `/catalog` opened the Library, which has
 * no catalog row.
 *
 * Pure: replies in, rows and document lines out. Row id: `assets:<s3_key>`.
 */

import type { StateKey } from "../../../../r4-console-core/src/render/index";
import { type Rec, codeLines, fieldsLines, headingLine, isRec, join, num, proseLines, rec, rowsUnder, text } from "./read";
import type { DocLine, PickerGroup, PickerItem } from "./types";

export const CATALOG_GROUPS: readonly PickerGroup[] = [
  // 2026-12-25 (audits C4, C5): `catalog-facts.ts`.
  { key: "inventory", title: "Inventory" },
  { key: "assets", title: "Science catalog" },
  { key: "registered", title: "Registered catalogs" },
];
export const CATALOG_EMPTY = "no assets in this project's science catalog";
/** The most rows one read asks for (the RPC's own cap). */
export const CATALOG_LIMIT = 100;

const READY: ReadonlySet<string> = new Set(["ready", "complete", "indexed"]);
const FAILED: ReadonlySet<string> = new Set(["failed", "error"]);

function assetState(state: string): StateKey {
  const word = state.toLowerCase();
  if (READY.has(word)) return "done";
  return FAILED.has(word) ? "failed" : "waiting";
}

/** The asset's key without the project's prefix (every row has it). */
function shortKey(key: string, project: string): string {
  const prefix = project.endsWith("/") ? project : `${project}/`;
  return project !== "" && key.startsWith(prefix) && key.length > prefix.length ? key.slice(prefix.length) : key;
}

function assetRow(row: Rec, project: string): PickerItem {
  const key = text(row.s3_key);
  const state = text(row.state);
  return {
    id: `assets:${key}`,
    group: "assets",
    title: shortKey(key, project),
    detail: text(row.summary) || text(row.deterministic_summary),
    right: join([text(row.detected_modality), state]),
    state: assetState(state),
  };
}

/** `catalog_search` → `{ project_id, query, results: [...] }`: one row per
 * asset with a key, in the order sent (the server ranks a search). */
export function catalogItems(reply: unknown): PickerItem[] {
  const project = text(rec(reply).project_id);
  const seen = new Set<string>();
  return rowsUnder(reply, "results")
    .map((row) => assetRow(row, project))
    .filter((item) => item.id !== "assets:" && !seen.has(item.id) && seen.add(item.id) !== undefined);
}

/** The asset key of a row id, or null. */
export function assetOf(id: string): string | null {
  return id.startsWith("assets:") && id.length > "assets:".length ? id.slice("assets:".length) : null;
}

/** The raw row of `key` in a `catalog_search` reply, or null. */
export function assetRowOf(reply: unknown, key: string): Rec | null {
  return rowsUnder(reply, "results").find((row) => text(row.s3_key) === key) ?? null;
}

function count(value: unknown): string {
  const n = num(value);
  return n === null ? "" : String(n);
}

function vectors(links: Rec): string {
  const rows = count(links.vector_rows ?? links.vectors);
  if (rows === "") return "";
  return join([rows, text(links.embedding_model), count(links.embedding_dim) === "" ? "" : `dim ${count(links.embedding_dim)}`]);
}

function linkPairs(links: Rec): Array<readonly [string, string]> {
  return [
    ["document", text(links.document_id ?? links.document)],
    ["linked via", text(links.via)],
    ["chunks", count(links.chunk_count ?? links.chunks)],
    ["vectors", vectors(links)],
  ];
}

function tagsOf(row: Rec): string {
  return Array.isArray(row.tags) ? row.tags.map((tag) => text(String(tag))).filter((tag) => tag !== "").join(", ") : "";
}

/** The detail page of one asset, from its `catalog_search` row. */
export function assetLines(row: Rec, width: number): DocLine[] {
  const links = rec(row.links);
  const score = num(row.relevance_score);
  const summary = text(row.summary) || text(row.deterministic_summary);
  return [
    headingLine(text(row.s3_key)),
    ...fieldsLines(
      [
        ["state", text(row.state)],
        ["modality", text(row.detected_modality)],
        ["tags", tagsOf(row)],
        ["relevance", score === null || score === 0 ? "" : score.toFixed(2)],
        ...linkPairs(links),
      ],
      width,
    ),
    ...(summary === "" ? [] : [[], headingLine("Summary"), ...proseLines(summary, width)]),
  ];
}

/** The lines of a `catalog_read` reply (a byte-bounded preview): where the
 * bytes are, then the text. `{}` (no such RPC, an older bridge) gives []. */
export function previewLines(reply: unknown, width: number): DocLine[] {
  if (!isRec(reply) || typeof reply.text !== "string") return [];
  const total = num(reply.total_size);
  const where = join([
    total === null ? "" : `${num(reply.length) ?? 0} of ${total} bytes`,
    reply.truncated === true ? "truncated" : "",
    text(reply.read_source) === "" ? "" : `source ${text(reply.read_source)}`,
  ]);
  return [[], headingLine("Preview"), ...proseLines(where, width, "dim"), ...codeLines(reply.text, width)];
}
