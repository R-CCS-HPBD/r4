/**
 * The management cards (`/workflow list`, `/loop status <id>`, `/graph <id>`,
 * …) over the companion bridge, as the console asks for them, so they work in
 * chat tabs too. The ACP side of the same cards is in `agent-view.ts`.
 * No vscode import.
 */

import { buildMgmtCardParams, cardPayload, MGMT_CARD_QUERY_MAP } from "../mgmt-card-map";

export interface CardQuery {
  requestId: string;
  sessionId: string;
  kind: string;
  arg?: string;
}

type Request = (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

/** The card message for one query; a failure is a card with its reason. */
export async function bridgeMgmtCard(request: Request, query: CardQuery): Promise<Record<string, unknown>> {
  const { requestId, sessionId, kind, arg } = query;
  const card = { type: "mgmtCard", requestId, sessionId, kind, at: new Date().toISOString() };
  try {
    const params = buildMgmtCardParams(kind, arg);
    const payload = await request(MGMT_CARD_QUERY_MAP[kind]!.method, params, 30_000);
    return { ...card, payload: cardPayload(kind, payload, arg), status: "ok" };
  } catch (error) {
    return { ...card, status: "error", error: error instanceof Error ? error.message : String(error) };
  }
}
