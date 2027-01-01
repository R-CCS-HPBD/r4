/** The dock of shell2 (lane UX-S3): the Ask card above the composer. */

import { cardKey } from "./keys";
import { noteKey } from "./note";
import type { Ask, DockState, KeyResult } from "./types";

export * from "./types";
export { answerCalls, runCalls } from "./answer";
export { type Placed, THREAD_MIN_ROWS, dockCap, fitThread, placeDock } from "./cap";
export { dockFace, focusAsk, focusNext, syncDock } from "./focus";
export { type Guard, type GuardedKey, BURST_MS, GUARD_MS, guardKey, guardMsOf, guardStart, guardedKey } from "./guard";
export { ANSWER_EMPTY_HINT, CONFIRM_HINT, GUARD_HINT, LEAVE_KEY, NOTE_EMPTY_HINT, STANDING_NOTE_HINT, chooseHint, refusedHint } from "./hint";
export { REFUSED_MS, type RefusedKey, refusedAfter, refusedKey } from "./refused";
export { cardKey } from "./keys";
export { noteKey, notePaste } from "./note";
export { DRAFT_KEPT, EDIT_REQUEST, EDIT_REQUEST_LABEL, type PlanAsk, planDraft, planEditAnswer, planRequest, withPlanEdit } from "./plan-edit";
export { PLAN_ASK_LABEL, PLAN_AUTO_LABEL, PLAN_TEXT_MAX, type ShapeOptions, planText, shapeAsk } from "./shape";
export { REWIND_ID, REWIND_MAX, REWIND_NONE, REWIND_PICK, REWIND_PROMPT, REWIND_REASON, REWIND_UNSUPPORTED, isRewind, rewindAsk } from "./rewind";
export { dockFaceRows, dockFooterKeys, dockPage, dockRoom, withDockScroll } from "./render";

/** One key on the focused card, whatever its stage. */
export function dockKey(state: DockState, ask: Ask, chord: string): KeyResult {
  return state.stage === "note" ? noteKey(state, ask, chord) : cardKey(state, ask, chord);
}
