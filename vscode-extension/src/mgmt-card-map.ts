/**
 * M5 host-side card query map — pure module (no vscode imports) so the
 * unit test can load it under plain node. Mirrors the bridge methods the
 * TUI slash verbs use exactly (same names, same param names). `acp` is the
 * same query on `r4 acp`, which names its methods differently; before
 * 2026-12-16 the bridge names went to ACP and every card failed there.
 */
export interface MgmtCardQueryDef {
  /** The companion bridge's method. */
  method: string;
  /** The `r4 acp` method; absent when ACP does not serve this card. */
  acp?: string;
  /** Required parameter slot filled from the verb argument, when any. */
  argParam?: string;
}

export const MGMT_CARD_QUERY_MAP: Partial<Record<string, MgmtCardQueryDef>> = {
  "wf-list": { method: "workflow.list", acp: "workflows/list" },
  "wf-show": { method: "workflow_describe", acp: "workflows/describe", argParam: "workflow_name" },
  "wf-run": { method: "workflow.detail", acp: "workflows/detail", argParam: "execution_id" },
  "wf-results": { method: "workflow.results", acp: "workflows/results", argParam: "execution_id" },
  "wf-export": { method: "workflow.export", argParam: "workflow_name" },
  "loop-list": { method: "research_loop.list", acp: "research/loops" },
  "loop-status": { method: "research_loop.status", acp: "research/loops", argParam: "loop_id" },
  "session-view": { method: "research_session.view", acp: "research/session" },
  "knowledge-status": { method: "research_knowledge.status", acp: "research/session" },
  "knowledge-detail": { method: "get_knowledge" },
  "knowledge-graph": { method: "knowledge_graph_content", acp: "knowledge/graph_content", argParam: "graph_id" },
};

export const MGMT_KINDS: ReadonlySet<string> = new Set(Object.keys(MGMT_CARD_QUERY_MAP));

/** Build the params record for one query. Throws when the arg is missing. */
export function buildMgmtCardParams(kind: string, arg?: string): Record<string, unknown> {
  const def = MGMT_CARD_QUERY_MAP[kind];
  if (!def) throw new Error(`unknown management kind "${kind}"`);
  if (def.argParam && !arg) {
    throw new Error(`${kind} needs an argument (${def.argParam})`);
  }
  const params: Record<string, unknown> = {};
  if (def.argParam) params[def.argParam] = arg;
  return params;
}

type Payload = Record<string, unknown>;

function asRecord(value: unknown): Payload {
  return value && typeof value === "object" ? (value as Payload) : {};
}

/** The payload a card draws, from the bridge's reply. */
export function cardPayload(kind: string, reply: unknown, arg?: string): unknown {
  // The bridge sends one graph's content record; the card lists graph rows.
  if (kind === "knowledge-graph") return { graphs: [reply] };
  if (kind === "wf-show") return { workflow_name: arg, ...asRecord(reply) };
  return reply;
}

const ACTIVE_LOOP = new Set(["running", "paused", "pending"]);

/** ACP answers loops and the session view in one record each; a card draws its part. */
const FROM_ACP: Record<string, (reply: Payload) => unknown> = {
  "loop-list": (reply) => {
    const loops = Array.isArray(reply.loops) ? reply.loops : [];
    return { ...reply, loops, active_count: loops.filter((l) => ACTIVE_LOOP.has(String(asRecord(l).status))).length };
  },
  "loop-status": (reply) => {
    if (!reply.detail) throw new Error(String(reply.detail_error ?? "loop not found"));
    return { project_id: reply.project_id, ...asRecord(reply.detail) };
  },
  "knowledge-status": (reply) => asRecord(reply.knowledge),
};

/** One card over `r4 acp`: the method to ask, or why it cannot be asked. */
export function acpCardMethod(kind: string): string {
  const def = MGMT_CARD_QUERY_MAP[kind];
  if (!def) throw new Error(`unknown management kind "${kind}"`);
  if (!def.acp) throw new Error(`this card needs the console's backend: set r4.agent.backend to "bridge"`);
  return def.acp;
}

export function acpCardPayload(kind: string, reply: unknown, arg?: string): unknown {
  const adapt = FROM_ACP[kind];
  return adapt ? adapt(asRecord(reply)) : cardPayload(kind, reply, arg);
}
