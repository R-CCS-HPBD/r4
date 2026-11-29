/**
 * What an answer sends (plan section 3.2: answering an Ask goes through
 * the bridge's own calls, never through a view op). Pure but for
 * `runCalls`, which only calls its ports.
 *
 * The id of an Ask names its bridge call: `approval:<id>` is answered with
 * `approval_response`, `question:<id>` with `ask_user_response`
 * (`r4-console-core/src/project/asks.ts` makes these ids).
 */

import {
  type ApprovalDecision,
  type Ask,
  type DockCall,
  type DockEffect,
  type DockPorts,
  NOT_ANSWERABLE,
  UNKNOWN_OPTION,
  isPlanAction,
} from "./types";

const APPROVAL_DECISIONS = ["once", "always", "reject"] as const;

type CallBuilder = (id: string, effect: DockEffect) => DockCall[];

function isApprovalDecision(optionId: string | undefined): optionId is ApprovalDecision {
  return optionId !== undefined && (APPROVAL_DECISIONS as readonly string[]).includes(optionId);
}

function approvalCalls(id: string, effect: DockEffect): DockCall[] {
  if (effect.kind === "reject") return [{ call: "approval", id, decision: "reject" }];
  if (!isApprovalDecision(effect.optionId)) return [{ call: "toast", text: UNKNOWN_OPTION }];
  const calls: DockCall[] = [{ call: "approval", id, decision: effect.optionId }];
  if (effect.note !== undefined) calls.push({ call: "message", text: effect.note });
  return calls;
}

function questionCalls(id: string, effect: DockEffect): DockCall[] {
  if (effect.kind === "reject") return [{ call: "question", id, answer: null }];
  const { optionId, note } = effect;
  const answer = optionId === undefined ? note : note === undefined ? optionId : `${optionId} (${note})`;
  return answer === undefined ? [] : [{ call: "question", id, answer }];
}

function planCalls(sessionId: string, effect: DockEffect): DockCall[] {
  const action = effect.kind === "reject" ? "keep_planning" : effect.optionId;
  if (!isPlanAction(action)) return [{ call: "toast", text: UNKNOWN_OPTION }];
  // confirm_plan has no note field: the next message is the plan revision.
  return [{ call: "plan", sessionId, action }];
}

const CALL_BUILDERS: Record<string, CallBuilder> = {
  approval: approvalCalls,
  question: questionCalls,
  plan: planCalls,
};

/**
 * The calls that carry out `effect` on `ask`, in the order to make them.
 *
 * `effect.askId !== ask.id`: `[]`.
 *
 * The Ask id is split at its FIRST colon into a prefix and a wire id
 * (`approval:7` → `approval`, `7`; `question:a:b` → `question`, `a:b`).
 * No colon, an empty wire id, or a prefix other than `approval`, `question`
 * and `plan`: `[{ call: "toast", text: NOT_ANSWERABLE }]`.
 *
 * Prefix `approval`:
 * - `reject` effect: `[{ call: "approval", id, decision: "reject" }]`.
 * - `answer` effect whose `optionId` is `once`, `always` or `reject`:
 *   `{ call: "approval", id, decision: optionId }`, and after it, only
 *   when the effect has a `note`, `{ call: "message", text: note }` (the
 *   note is sent as the user's next message).
 * - `answer` effect with any other `optionId`, or with none:
 *   `[{ call: "toast", text: UNKNOWN_OPTION }]`.
 *
 * Prefix `question`:
 * - `reject` effect: `[{ call: "question", id, answer: null }]`.
 * - `answer` effect: one call `{ call: "question", id, answer }` where
 *   `answer` is `optionId` (no note), `note` (no optionId), or
 *   `"<optionId> (<note>)"` (both). Neither: `[]`.
 *
 * Prefix `plan`: the three real option ids keep their names as actions;
 * `reject` means `keep_planning`; anything else gets `UNKNOWN_OPTION`.
 */
export function answerCalls(ask: Pick<Ask, "id">, effect: DockEffect): DockCall[] {
  if (effect.askId !== ask.id) return [];
  const colon = ask.id.indexOf(":");
  const prefix = ask.id.slice(0, colon);
  const id = ask.id.slice(colon + 1);
  const builder = colon >= 0 && id !== "" && Object.hasOwn(CALL_BUILDERS, prefix) ? CALL_BUILDERS[prefix] : undefined;
  if (builder === undefined) return [{ call: "toast", text: NOT_ANSWERABLE }];
  return builder(id, effect);
}

/** Make the calls, in order: `approval` → `ports.answerApproval(id,
 * decision)`, `question` → `ports.answerQuestion(id, answer)`, `message`
 * → `ports.submit(text)`, `toast` → `ports.toast(text)`. */
export function runCalls(calls: readonly DockCall[], ports: DockPorts): void {
  for (const call of calls) {
    switch (call.call) {
      case "approval":
        ports.answerApproval(call.id, call.decision);
        break;
      case "question":
        ports.answerQuestion(call.id, call.answer);
        break;
      case "plan":
        if (ports.confirmPlan) ports.confirmPlan(call.action, call.sessionId);
        else ports.toast(NOT_ANSWERABLE);
        break;
      case "message":
        ports.submit(call.text);
        break;
      case "toast":
        ports.toast(call.text);
        break;
    }
  }
}
