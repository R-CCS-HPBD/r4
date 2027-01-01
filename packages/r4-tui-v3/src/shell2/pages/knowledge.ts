/**
 * The Knowledge page (audits K1, K4, K5, K8, slash A28, keys C29;
 * 2026-12-24): what the project knows, in one picker.
 *
 * - "Agent proposals": an agent's pending proposals to extend a knowledge
 *   graph (`knowledge.graph_proposals`). A person decides each one: `.`
 *   offers approve and reject, each asked first. The classic shell had
 *   `[` `]` `a` `r` in the graph panel; the next shell had nothing, so an
 *   agent's write to the graph could not be gated from it.
 * - "Project knowledge": the project's knowledge artifacts
 *   (`knowledge.artifacts`, the UMRS `/k2/artifacts` list), with who added
 *   each one. The Library's "Knowledge" group is the agent's own patterns
 *   and lessons, a different thing.
 * - "Knowledge graphs": the registered graphs (`knowledge.graphs`); Enter
 *   opens a graph's nodes and edges (`knowledge_graph_content`).
 *
 * Pure: replies in, rows and document lines out. The row mapping of the
 * artifacts and the proposals is the classic one (`adapters/*-mappers.ts`).
 */

import { type StateKey, plural } from "../../../../r4-console-core/src/render/index";
import { mapArtifactsToKnowledgeObjects } from "../../adapters/knowledge-mappers";
import { mapGraphProposal, mapGraphSummary } from "../../adapters/science-mappers";
import { CONFIRMS } from "./changes";
import { type Rec, day, fieldsLines, headingLine, join, num, proseLines, rec, rowsUnder, text } from "./read";
import { proposalBody } from "./proposal";
import type { DocLine, PickerGroup, PickerItem } from "./types";

export const KNOWLEDGE_GROUPS: readonly PickerGroup[] = [
  // 2026-12-25 (audits K2, K3, K7): lines about the project, `knowledgeLeadItems`.
  { key: "project", title: "This project" },
  { key: "proposals", title: "Agent proposals" },
  { key: "artifacts", title: "Project knowledge" },
  { key: "graphs", title: "Knowledge graphs" },
];
export const KNOWLEDGE_EMPTY = "no project knowledge yet: /upload a file, or /save a reply";
/** Artifacts one read asks for. */
export const ARTIFACTS_PAGE_SIZE = 100;
/** Graphs whose proposals one read asks for; more are named, not asked. */
export const PROPOSAL_GRAPHS_MAX = 12;
/** Nodes and edges a graph page asks for (the classic limits). */
export const GRAPH_NODE_LIMIT = 200;
export const GRAPH_EDGE_LIMIT = 400;

/** The lines above the rows (2026-12-25; K7, K3, K2): can the project run
 * (Enter opens the Research page), what it is built from, and how to ask.
 * The build line has counts that were read and nothing else: the classic
 * strip also named extraction and coverage, which no reply carries. */
export function knowledgeLeadItems(input: { readiness: PickerItem; artifacts: unknown; graphs: unknown }): PickerItem[] {
  const base = { group: "project", right: "", lead: true, wrap: true, enterable: false };
  const built = join([countOf(input.artifacts, "artifacts", "item", "items"), countOf(input.graphs, "graphs", "graph", "graphs")]);
  const empty = rowsUnder(input.artifacts, "artifacts").length + rowsUnder(input.graphs, "graphs").length === 0;
  return [
    { ...input.readiness, lead: true },
    ...(built === "" ? [] : [{ ...base, id: "project:built", title: "built from", detail: empty ? KNOWLEDGE_EMPTY : built }]),
    { ...base, id: "project:ask", title: "ask", detail: "type a question and press enter: the answer comes with its evidence" },
  ];
}

/** `12 items`: the server's total, else the rows it sent; "" for a read
 * that did not come. */
function countOf(reply: unknown, key: string, one: string, many: string): string {
  if (reply === undefined) return "";
  return plural(num(rec(reply).total) ?? rowsUnder(reply, key).length, one, many);
}

const ARTIFACT_STATE: Readonly<Record<string, StateKey>> = { ready: "done", indexing: "running", stale: "waiting", error: "failed" };

/** `knowledge.artifacts` → `{ artifacts: [...] }`: `name · who added it`,
 * the kind, the embedding state and the day it was added. */
export function artifactItems(reply: unknown): PickerItem[] {
  const seen = new Set<string>();
  return mapArtifactsToKnowledgeObjects(rec(reply).artifacts)
    .filter((one) => one.id !== "" && !seen.has(one.id) && seen.add(one.id) !== undefined)
    .map((one) => ({
      id: `artifacts:${text(one.id)}`,
      group: "artifacts",
      title: text(one.name),
      detail: join([(one.contributors ?? []).map(text).join(", "), text(one.kind ?? "")]),
      right: join([one.status, day(one.addedAt)]),
      state: ARTIFACT_STATE[one.status] ?? "waiting",
      actions: ["ask"],
    }));
}

/** The question `ask about it` drafts for an artifact row. */
export function artifactQuestion(row: PickerItem): string {
  return `From the project's knowledge, "${row.title}": what does it say that matters for our goal?`;
}

/** The detail page of one artifact, from its `knowledge.artifacts` row. */
export function artifactLines(reply: unknown, id: string, width: number): DocLine[] | null {
  const row = rowsUnder(reply, "artifacts").find((one) => text(one.artifact_id) === id);
  const [mapped] = row === undefined ? [] : mapArtifactsToKnowledgeObjects([row]);
  if (row === undefined || mapped === undefined) return null;
  return [
    headingLine(text(mapped.name)),
    ...fieldsLines(
      [
        ["id", text(mapped.id)],
        ["kind", text(mapped.kind ?? "")],
        ["state", mapped.status],
        ["added", day(mapped.addedAt)],
        ["added by", (mapped.contributors ?? []).map(text).join(", ")],
        ["graphs", (mapped.graphs ?? []).map(text).join(", ")],
        ["source", text(rec(row.metadata).source_uri ?? rec(row.metadata).filename)],
      ],
      width,
    ),
  ];
}

/** `knowledge.graphs` → `{ graphs: [...] }`. */
export function graphItems(reply: unknown): PickerItem[] {
  return rowsUnder(reply, "graphs")
    .map(mapGraphSummary)
    .filter((graph) => graph.graphId !== "")
    .map((graph) => ({
      id: `graphs:${text(graph.graphId)}`,
      group: "graphs",
      title: text(graph.name) || text(graph.graphId),
      detail: text(graph.description),
      right: join([text(graph.kind), text(graph.status)]),
    }));
}

/** The graph ids of a `knowledge.graphs` reply, in order. */
export function graphIds(reply: unknown): string[] {
  return rowsUnder(reply, "graphs")
    .map((row) => text(row.graph_id))
    .filter((id) => id !== "");
}

/** `knowledge.graph_proposals` replies → the pending proposals, each a row
 * that needs the user. */
export function proposalItems(replies: readonly unknown[]): PickerItem[] {
  const seen = new Set<string>();
  return replies
    .flatMap((reply) => rowsUnder(reply, "proposals"))
    .map(mapGraphProposal)
    .filter((one) => one.proposalId !== "" && !seen.has(one.proposalId) && seen.add(one.proposalId) !== undefined)
    .map((one) => ({
      id: `proposals:${text(one.proposalId)}`,
      group: "proposals",
      title: text(one.summary) || text(one.kind) || text(one.proposalId),
      detail: join([text(one.kind), one.graphId === "" ? "" : `graph ${text(one.graphId)}`, one.actor === "" ? "" : `by ${text(one.actor)}`]),
      right: day(one.createdAt),
      state: "needsYou" as StateKey,
      actions: ["approve", "reject"],
    }));
}

/** The detail page of one proposal: every field the server sent. */
export function proposalLines(replies: readonly unknown[], id: string, width: number): DocLine[] | null {
  const row = replies.flatMap((reply) => rowsUnder(reply, "proposals")).find((one) => text(one.proposal_id) === id || text(one.id) === id);
  if (row === undefined) return null;
  const one = mapGraphProposal(row);
  return [
    headingLine(text(one.summary) || text(one.kind) || id),
    ...fieldsLines(
      [
        ["proposal", text(one.proposalId)],
        ["kind", text(one.kind)],
        ["graph", text(one.graphId)],
        ["proposed by", text(one.actor)],
        ["status", text(one.status)],
        ["created", text(one.createdAt)],
      ],
      width,
    ),
    ...proposalBody(row, width),
    [],
    ...proseLines("press . to approve or reject it", width, "dim"),
  ];
}

export type KnowledgeRef = { kind: "proposal" | "artifact" | "graph"; id: string };

const REF_KINDS: Readonly<Record<string, KnowledgeRef["kind"]>> = { proposals: "proposal", artifacts: "artifact", graphs: "graph" };

/** What a Knowledge row id names, or null. */
export function knowledgeRefOf(id: string): KnowledgeRef | null {
  const colon = id.indexOf(":");
  // An own key only: `constructor:x` names nothing.
  const group = id.slice(0, Math.max(0, colon));
  const kind = Object.hasOwn(REF_KINDS, group) ? REF_KINDS[group] : undefined;
  const rest = id.slice(colon + 1);
  return kind === undefined || rest === "" ? null : { kind, id: rest };
}


/** The Actions rows of a proposal row: `do:approve:<row id>`. */
export function proposalActionItems(row: PickerItem): PickerItem[] {
  if (knowledgeRefOf(row.id)?.kind !== "proposal") return [];
  return (["approve", "reject"] as const).map((verb) => ({ id: `do:${verb}:${row.id}`, group: "actions", title: verb, detail: row.title, right: CONFIRMS }));
}

/** What an action row decides, or null for an id that is not one of these. */
export function proposalActionOf(actionId: string): { proposalId: string; approved: boolean } | null {
  const match = /^do:(approve|reject):proposals:(.+)$/su.exec(actionId);
  return match === null ? null : { proposalId: match[2] ?? "", approved: match[1] === "approve" };
}

/** The toast after a decision. */
export function decidedText(approved: boolean, reply: unknown): string {
  const status = text(rec(reply).status);
  const base = approved ? "proposal approved" : "proposal rejected";
  return status === "" || status === (approved ? "approved" : "rejected") ? base : `${base} (${status})`;
}

function nodeTypeCounts(nodes: readonly Rec[]): string {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    const type = text(node.type) || text(node.label) || "node";
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return [...counts].map(([type, n]) => `${n} ${type}`).join(", ");
}

function edgeLine(edge: Rec, names: ReadonlyMap<string, string>, width: number): DocLine[] {
  const end = (value: unknown): string => names.get(text(value)) ?? text(value);
  return proseLines(`${end(edge.from)} -> ${end(edge.to)}${text(edge.label || edge.type) === "" ? "" : `  (${text(edge.label || edge.type)})`}`, width);
}

/** The page of one graph (`knowledge_graph_content`): the counts, the
 * nodes by name, the edges by their ends' names. */
export function graphLines(reply: unknown, width: number): DocLine[] {
  const graph = rec(reply);
  const nodes = rowsUnder(reply, "nodes");
  const edges = rowsUnder(reply, "edges");
  const names = new Map(nodes.map((node) => [text(node.id) || text(node.node_id), text(node.name) || text(node.label) || text(node.id)]));
  const counts = join([plural(nodes.length, "node", "nodes"), plural(edges.length, "edge", "edges"), graph.truncated === true ? "truncated: the graph has more" : ""]);
  return [
    headingLine(text(graph.name) || text(graph.graph_id)),
    ...fieldsLines(
      [
        ["graph", text(graph.graph_id)],
        ["kind", text(graph.kind)],
        ["owner", text(graph.owner_id)],
        ["shown", counts],
        ["node types", nodeTypeCounts(nodes)],
      ],
      width,
    ),
    ...(nodes.length === 0 ? [] : [[], headingLine("Nodes")]),
    ...nodes.flatMap((node) => proseLines(join([text(node.name) || text(node.label) || text(node.id), text(node.type)]), width)),
    ...(edges.length === 0 ? [] : [[], headingLine("Edges")]),
    ...edges.flatMap((edge) => edgeLine(edge, names, width)),
  ];
}

/** The detail of one of the agent's own patterns or lessons (audit K8):
 * the description, the evidence and the context the Library row drops. */
export function memoryLines(reply: unknown, rowId: string, width: number): DocLine[] | null {
  const match = /^knowledge:(pattern|lesson):(.+)$/su.exec(rowId);
  if (match === null) return null;
  const row = rowsUnder(reply, match[1] === "pattern" ? "patterns" : "lessons").find((one) => text(one.id) === match[2]);
  if (row === undefined) return null;
  const confidence = num(row.confidence);
  return [
    headingLine(text(row.title) || text(row.lesson)),
    ...fieldsLines(
      [
        ["kind", match[1] === "pattern" ? join(["pattern", text(row.pattern_type)]) : join(["lesson", text(row.category)])],
        ["confidence", confidence === null ? "" : confidence.toFixed(2)],
        ["created", text(row.created_at)],
      ],
      width,
    ),
    ...section("Description", text(row.description), width),
    ...section("Evidence", evidenceText(row.evidence), width),
    ...section("Context", text(row.context), width),
  ];
}

function evidenceText(value: unknown): string {
  if (Array.isArray(value)) return value.map((one) => text(typeof one === "string" ? one : JSON.stringify(one))).join("; ");
  return text(value);
}

function section(title: string, words: string, width: number): DocLine[] {
  return words === "" ? [] : [[], headingLine(title), ...proseLines(words, width)];
}
