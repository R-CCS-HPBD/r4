/**
 * The inline cards of the bridge backend (ADR-103 VP-2): tool approvals,
 * agent questions, the plan confirmation and a draft handed back after a
 * refused turn. Pure reducer group, slotted into the store's chain.
 */

import type { ApprovalAsk, InboundEvent } from '@/types/protocol';

export interface QuestionAsk {
  id: string | number;
  question: string;
  options: string[];
}

export interface PlanAsk {
  /** What the user asked for. */
  request: string;
  /** The agent's latest reply for the request: the plan, or after a typed
   * revision the revised plan or the agent's question about it; "" when the host has none. */
  plan: string;
  /** Replies before it for the same request, newest first (set only when there are any). */
  earlier?: string[];
}

function toPlanAsk(e: { request?: unknown; plan?: unknown; earlier?: unknown }): PlanAsk {
  const earlier = Array.isArray(e.earlier) ? e.earlier.map((text) => String(text).trim()).filter(Boolean) : [];
  return { request: String(e.request ?? '').trim(), plan: String(e.plan ?? '').trim(), ...(earlier.length ? { earlier } : {}) };
}

export interface AsksSlice {
  /** Open approval cards per session, oldest first (each is answered on its own). */
  approvals: Record<string, ApprovalAsk[]>;
  questions: Record<string, QuestionAsk[]>;
  /** A plan waiting for an answer, by session. */
  planConfirm: Record<string, PlanAsk>;
  /** The latest draft to put back in the composer; `seq` makes repeats distinct. */
  /** No `sessionId`: the send failed before a session existed (any view takes it). */
  restoreDraft?: { sessionId?: string; text: string; seq: number; force?: boolean };
}

export const initialAsks: AsksSlice = { approvals: {}, questions: {}, planConfirm: {} };

function without<T extends { id: string | number }>(list: T[] | undefined, id: string | number): T[] {
  return (list ?? []).filter((item) => item.id !== id);
}

function withKey<T>(map: Record<string, T>, key: string, value: T | undefined): Record<string, T> {
  const next = { ...map };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

function onApproval(asks: AsksSlice, event: Extract<InboundEvent, { type: 'approvalRequest' }>): AsksSlice {
  const { type: _type, sessionId, ...ask } = event;
  const list = without(asks.approvals[sessionId], ask.id);
  return { ...asks, approvals: { ...asks.approvals, [sessionId]: [...list, ask] } };
}

function onQuestion(asks: AsksSlice, event: Extract<InboundEvent, { type: 'askUserRequest' }>): AsksSlice {
  const list = without(asks.questions[event.sessionId], event.id);
  const ask = { id: event.id, question: event.question, options: event.options };
  return { ...asks, questions: { ...asks.questions, [event.sessionId]: [...list, ask] } };
}

/** A new message, a stop or the card's own answer ends the plan question for that session. */
function closePlan(asks: AsksSlice, sessionId: string): AsksSlice {
  if (!(sessionId in asks.planConfirm)) return asks;
  return { ...asks, planConfirm: withKey(asks.planConfirm, sessionId, undefined) };
}

function withDraft(asks: AsksSlice, sessionId: string | undefined, text: string, force: boolean): AsksSlice {
  const target = typeof sessionId === 'string' && sessionId ? { sessionId } : {};
  return { ...asks, restoreDraft: { ...target, text, seq: (asks.restoreDraft?.seq ?? 0) + 1, force } };
}

/** A session that replaced a lost one hands the unanswered prompt back
 * (never over a new draft: `force` stays off). */
function onSessionReplaced(asks: AsksSlice, event: Extract<InboundEvent, { type: 'sessionSelected' }>): AsksSlice {
  const lost = event.replaced?.lostPrompt;
  return lost ? withDraft(asks, event.session.id, lost, false) : asks;
}

type Handler = (asks: AsksSlice, event: any) => AsksSlice;

const HANDLERS: Record<string, Handler> = {
  approvalRequest: onApproval,
  approvalResolved: (asks, e) => ({
    ...asks,
    approvals: { ...asks.approvals, [e.sessionId]: without(asks.approvals[e.sessionId], e.id) },
  }),
  askUserRequest: onQuestion,
  askUserResolved: (asks, e) => ({
    ...asks,
    questions: { ...asks.questions, [e.sessionId]: without(asks.questions[e.sessionId], e.id) },
  }),
  planConfirm: (asks, e) => ({
    ...asks,
    planConfirm: withKey(asks.planConfirm, e.sessionId, toPlanAsk(e)),
  }),
  'ui/planAnswer': (asks, e) => closePlan(asks, e.sessionId),
  planResolved: (asks, e) => closePlan(asks, e.sessionId),
  restoreDraft: (asks, e) => withDraft(asks, e.sessionId, e.text, Boolean(e.force)),
  sessionSelected: onSessionReplaced,
  userMessage: (asks, e) => closePlan(asks, e.sessionId),
  cancelled: (asks, e) => closePlan(asks, e.sessionId),
};

/** The asks after one event; the same object when the event is not an ask. */
export function reduceAsks(asks: AsksSlice, event: InboundEvent | { type: string }): AsksSlice {
  const handler = HANDLERS[event.type];
  return handler ? handler(asks, event) : asks;
}

/** The open asks of one session; null when there are none. */
export function openAsks(asks: AsksSlice, sessionId: string | undefined) {
  if (!sessionId) return null;
  const approvals = asks.approvals[sessionId] ?? [];
  const questions = asks.questions[sessionId] ?? [];
  const plan = asks.planConfirm[sessionId];
  const empty = approvals.length === 0 && questions.length === 0 && plan === undefined;
  return empty ? null : { approvals, questions, plan };
}
