/**
 * The composer's side of the waiting cards (UX review 2026-12-30, D1).
 *
 * The plan card has no key trap: the composer keeps focus under it, so its
 * keys arrive in the composer's key chain. This module holds the card's
 * state (marked row, hint) and decides each key with lib/plan-card-model;
 * the ChatPanel calls in with one line per handler. It also feeds the card
 * guard with the composer's typing, and routes a key to the approval card
 * when the composer kept native focus.
 */

import type { KeyEvent } from "@opentui/core";
import { createSignal } from "solid-js";
import { activeTab, workspace } from "../stores";
import { confirmPlanRow } from "../bridge/plan-bridge";
import { cardAppeared, cardGone, cardGuarded, noteTextKey } from "../lib/card-guard";
import { planKeyAction, type PlanKeyAction, type PlanRow } from "../lib/plan-card-model";
import { approvalCardKey } from "./approval-card-keys";
import { keyTrapInsertChar, keyTrapWouldInsert } from "./key-trap";

const [planSelected, setPlanSelected] = createSignal<PlanRow>("ask");
/** Why the card's key line is a hint: Enter came under the guard, or
 * Shift+Tab asked for a mode change the card does not give. */
export type PlanHint = "guard" | "mode";
const [planHint, setPlanHint] = createSignal<PlanHint | null>(null);

/** The marked row of the plan card on screen. */
export { planSelected, planHint };

/** Is the active tab's plan card the layer that takes keys? (A tool
 * approval outranks it: approvals gate forward progress.) */
export function planCardWaiting(): boolean {
  const tab = activeTab();
  return Boolean(tab.planAwaitingConfirmation && !tab.toolApproval);
}

function planGuardId(): string {
  return `plan:${workspace.activeChatTabId}`;
}

let shownGuardId: string | null = null;

/** The card appeared (or a revised plan replaced it): the narrowest row is
 * marked again and the guard starts. Call from the card's mount and when
 * the pending request changes. */
export function planCardShown(): void {
  planCardHidden();
  shownGuardId = planGuardId();
  cardAppeared(shownGuardId, Date.now());
  setPlanSelected("ask");
  setPlanHint(null);
}

/** The card left the screen. */
export function planCardHidden(): void {
  if (shownGuardId) cardGone(shownGuardId);
  shownGuardId = null;
}

/** Mark a row and answer with it (Enter, or a click on the row). */
export function answerPlanCard(row: PlanRow): void {
  setPlanSelected(row);
  setPlanHint(null);
  void confirmPlanRow(row);
}

function applyPlanAction(action: PlanKeyAction): boolean {
  switch (action.kind) {
    case "confirm":
      answerPlanCard(action.row);
      return true;
    case "select":
      setPlanSelected(action.row);
      setPlanHint(null);
      return true;
    case "ignored":
      setPlanHint("guard");
      return true;
    default:
      return false;
  }
}

/** Shift+Tab while a plan waits: the mode stays, the card stays, and its
 * key line names the keys that answer. True: a plan waits (the key is used
 * up); false: none does, and the key rotates the mode as always. */
export function planHoldsMode(): boolean {
  if (!planCardWaiting()) return false;
  setPlanHint("mode");
  return true;
}

function isShiftTab(event: KeyEvent): boolean {
  return event.name === "tab" && Boolean(event.shift);
}

/** One composer key while a plan waits. True: the card took it. False: it
 * is the composer's (text, history, Esc on a draft, Enter on a message). */
export function planCardKey(event: KeyEvent, draftEmpty: boolean): boolean {
  if (!planCardWaiting()) return false;
  // The "mode not changed" line has been read once another key comes.
  if (planHint() === "mode" && !isShiftTab(event)) setPlanHint(null);
  const action = planKeyAction(event.name ?? "", {
    selected: planSelected(),
    draftEmpty,
    guarded: cardGuarded(planGuardId(), Date.now()),
  });
  if (!applyPlanAction(action)) return false;
  event.preventDefault();
  return true;
}

/** Every key of the composer passes here first: a printable one is typing,
 * which the card guard needs to know about. */
export function noteComposerKey(event: KeyEvent): void {
  // At an approval card the card decides what is text (it sees the key next).
  if (activeTab().toolApproval) return;
  if (keyTrapWouldInsert(event)) noteTextKey(Date.now());
}

/** A key at the composer while an approval card waits (the composer can
 * keep native focus): the card decides it. */
export function approvalKeyFromComposer(event: KeyEvent): boolean {
  return approvalCardKey(event.name || event.sequence || "", keyTrapInsertChar(event), Boolean(event.ctrl));
}
