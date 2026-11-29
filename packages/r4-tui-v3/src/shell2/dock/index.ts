/** The dock of shell2 (lane UX-S3): the Ask card above the composer. */

import { cardKey } from "./keys";
import { noteKey } from "./note";
import type { Ask, DockState, KeyResult } from "./types";

export * from "./types";
export { answerCalls, runCalls } from "./answer";
export { type Placed, dockCap, fitThread, placeDock } from "./cap";
export { dockFace, focusAsk, focusNext, syncDock } from "./focus";
export { cardKey } from "./keys";
export { noteKey, notePaste } from "./note";
export { dockFaceRows, dockFooterKeys, dockPage, withDockScroll } from "./render";

/** One key on the focused card, whatever its stage. */
export function dockKey(state: DockState, ask: Ask, chord: string): KeyResult {
  return state.stage === "note" ? noteKey(state, ask, chord) : cardKey(state, ask, chord);
}
