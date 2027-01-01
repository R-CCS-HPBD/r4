/**
 * What the plan card shows while a plan waits for an answer. Pure.
 *
 * The session snapshot carries only the user's request, never the plan's
 * text, and it keeps that request unchanged when the user revises the plan by
 * typing (r4 companion/session.py, `_answer_pending_plan`). So an unchanged
 * request does not mean an unchanged plan (review 2026-12-30,
 * vscode-bridge-rubric-06): the card always shows the agent's latest reply
 * for the request, which is the revised plan or the agent's question about
 * it, and keeps the replies before it one click away. Only a turn that said
 * nothing (a Stop, "keep planning") leaves the card's text as it was.
 */

/** How many earlier replies a card keeps. */
const EARLIER_KEPT = 4;

export interface PlanCard {
  /** The request the plan is for (the snapshot's `plan_pending_request`). */
  request: string;
  /** The agent's latest reply for that request: what the card shows. */
  plan: string;
  /** Replies before it for the same request, newest first. */
  earlier: string[];
  /** The answer the user gave on the card; unset while it is open. */
  answered?: string;
}

/** The card after a turn that left a plan waiting for `request`. */
export function nextPlanCard(previous: PlanCard | undefined, request: string, reply: string): PlanCard {
  if (!previous || previous.request !== request) return { request, plan: reply, earlier: [] };
  const open = { request, plan: previous.plan, earlier: previous.earlier };
  if (!reply || reply === previous.plan) return open;
  const earlier = [previous.plan, ...previous.earlier].filter(Boolean).slice(0, EARLIER_KEPT);
  return { request, plan: reply, earlier };
}

/** "Keep planning" was chosen and the turn said nothing: the plan still
 * waits, but the card was answered and stays closed until the next reply. */
export function staysClosed(previous: PlanCard | undefined, reply: string): boolean {
  return previous?.answered === "keep_planning" && !reply;
}

/** The `planConfirm` event of a card (`earlier` only when there is one). */
export function planConfirmEvent(sessionId: string, card: PlanCard): Record<string, unknown> {
  const earlier = card.earlier.length ? { earlier: card.earlier } : {};
  return { type: "planConfirm", sessionId, request: card.request, plan: card.plan, ...earlier };
}

/**
 * The run the user chose on the card failed. If the plan still waits (the
 * host asks the snapshot), the card comes back unanswered and the choice
 * can be made again: this is that card. Undefined when no "run" answer is
 * outstanding (review 2026-12-30, repair round 2: the card used to
 * stay closed, and the only next step offered was to send the last typed
 * message again, which the backend reads as a revision of the plan).
 */
export function reopenedAfterFailure(card: PlanCard | undefined): PlanCard | undefined {
  if (!card?.answered?.startsWith("execute_")) return undefined;
  return { request: card.request, plan: card.plan, earlier: card.earlier };
}
