/**
 * The plan card's own fourth option (2026-12-25; audit chat G32, teams
 * PLAN-1, keys C22): keep planning, with the request that made the plan back
 * in the composer to change. The classic card has it as a button. The three
 * actions of `confirm_plan` come from the projection and stay as they are;
 * this one is the console's: it answers `keep_planning`, then fills the
 * draft. Pure.
 */

import type { Ask, DockEffect } from "./types";

export const EDIT_REQUEST = "edit_request";
export const EDIT_REQUEST_LABEL = "edit the request — it comes back to the composer, planning goes on";
/** The composer held a draft: nothing typed is lost. */
export const DRAFT_KEPT = "the request is in the composer; your draft is below it";

/** A plan Ask as `shape.ts` shows it: the plan's text is the preview, so
 * the request that made the plan is kept here (2026-12-30). */
export type PlanAsk = Ask & { request?: string };

/** The request that made the plan. The projection puts it in `preview`. */
export function planRequest(ask: PlanAsk): string {
  return ask.request ?? ask.preview ?? "";
}

function editable(ask: Ask): boolean {
  return ask.kind === "plan" && planRequest(ask).trim() !== "" && !ask.options.some((option) => option.id === EDIT_REQUEST);
}

/** The Ask as the card shows it: a plan with a request can be edited. */
export function withPlanEdit(ask: Ask): Ask {
  return editable(ask) ? { ...ask, options: [...ask.options, { id: EDIT_REQUEST, label: EDIT_REQUEST_LABEL }] } : ask;
}

/** The answer the bridge knows, when `effect` chose to edit; else undefined. */
export function planEditAnswer(ask: Ask, effect: DockEffect): DockEffect | undefined {
  if (ask.kind !== "plan" || effect.kind !== "answer" || effect.optionId !== EDIT_REQUEST) return undefined;
  return { kind: "answer", askId: effect.askId, optionId: "keep_planning" };
}

/** The new draft: the request, then what was typed before it. */
export function planDraft(ask: Ask, draft: string): string {
  const request = planRequest(ask);
  return draft.trim() === "" ? request : `${request}\n\n${draft}`;
}
