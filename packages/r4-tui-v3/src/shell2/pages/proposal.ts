/**
 * What an agent's graph proposal would add, in words (2026-12-25, UX
 * review finding 19: the page printed the server's JSON). Pure; never
 * throws.
 *
 * A proposal says it in one of two shapes: `payload` (or `changes`,
 * `proposal`, or the row itself) with `nodes` and `edges`, or the server's
 * own lists `proposed_operations`, `missing_information` and
 * `source_artifacts` (`GraphExtensionProposal`), whose entries are a line
 * of text or a record. Every field is drawn: a decision must not rest on a
 * part the page left out.
 */

import { type Rec, headingLine, isRec, join, proseLines, rec, rowsUnder, text } from "./read";
import type { DocLine } from "./types";

/** More entries of one list are counted, not drawn. */
export const PROPOSAL_ROWS_MAX = 100;

/** `free_energy` reads `free energy`. */
function words(key: string): string {
  return text(key).replace(/_/gu, " ");
}

/** A value as words: a list by its entries, a record by its fields. */
function valueText(value: unknown): string {
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(valueText).filter((one) => one !== "").join(", ");
  return isRec(value) ? fieldsText(value) : text(value);
}

/** `name: x · type: y`, without the keys in `skip`. */
function fieldsText(row: Rec, skip: ReadonlySet<string> = new Set()): string {
  const parts = Object.entries(row).filter(([key]) => !skip.has(key)).map(([key, value]) => [words(key), valueText(value)] as const);
  return join(parts.filter(([, value]) => value !== "").map(([key, value]) => `${key}: ${value}`));
}

const NODE_KEYS: ReadonlySet<string> = new Set(["name", "label", "id", "node_id", "type"]);
const EDGE_KEYS: ReadonlySet<string> = new Set(["from", "to", "source", "target", "label", "type"]);

function nodeName(node: Rec): string {
  return text(node.name) || text(node.label) || text(node.id) || text(node.node_id);
}

function nodeText(node: Rec): string {
  return join([nodeName(node), text(node.type), fieldsText(node, NODE_KEYS)]);
}

function edgeText(edge: Rec, names: ReadonlyMap<string, string>): string {
  const end = (value: unknown): string => names.get(text(value)) ?? text(value);
  const label = text(edge.label) || text(edge.type);
  return join([`${end(edge.from ?? edge.source)} -> ${end(edge.to ?? edge.target)}${label === "" ? "" : ` (${label})`}`, fieldsText(edge, EDGE_KEYS)]);
}

function listed(title: string, rows: readonly string[], width: number): DocLine[] {
  const shown = rows.filter((one) => one !== "");
  if (shown.length === 0) return [];
  const more = shown.length > PROPOSAL_ROWS_MAX ? [`and ${shown.length - PROPOSAL_ROWS_MAX} more`] : [];
  return [[], headingLine(`${title} (${shown.length})`), ...[...shown.slice(0, PROPOSAL_ROWS_MAX), ...more].flatMap((one) => proseLines(one, width))];
}

/** The lists of the server's own proposal row, and what each one is. */
const LISTS: ReadonlyArray<readonly [string, string]> = [
  ["proposed_operations", "What it would do"],
  ["missing_information", "What the graph lacks"],
  ["source_artifacts", "Taken from"],
];

function listTexts(value: unknown): string[] {
  return Array.isArray(value) ? value.map(valueText) : [];
}

const GRAPH_KEYS: ReadonlySet<string> = new Set(["nodes", "edges"]);

/** The blocks under a proposal's fields; [] when it names nothing. */
export function proposalBody(row: Rec, width: number): DocLine[] {
  const given = row.payload ?? row.changes ?? row.proposal;
  const body = isRec(given) ? given : { nodes: row.nodes, edges: row.edges };
  const nodes = rowsUnder(body, "nodes");
  const names = new Map(nodes.map((node) => [text(node.id) || text(node.node_id), nodeName(node)]));
  const rest = isRec(given) ? fieldsText(rec(given), GRAPH_KEYS) : valueText(given);
  return [
    ...listed("Nodes it would add", nodes.map(nodeText), width),
    ...listed("Edges it would add", rowsUnder(body, "edges").map((edge) => edgeText(edge, names)), width),
    ...(rest === "" ? [] : [[], headingLine("Details"), ...proseLines(rest, width)]),
    ...LISTS.flatMap(([key, title]) => listed(title, listTexts(row[key]), width)),
  ];
}
