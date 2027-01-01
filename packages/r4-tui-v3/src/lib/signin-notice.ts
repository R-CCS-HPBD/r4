/**
 * A signed-out console says so in the transcript, with the command that
 * signs in (UX review 2026-12-30, tui-classic-rubric-15: the only sign was
 * "signed-out" in the status bar). One keyed row per tab: it appears when
 * the bridge reports no credential and is rewritten once someone signs in.
 */

import { actions, eventScopedTab } from "../stores";
import { SIGNED_OUT_LINE } from "./first-steps";
import { isSignedOut } from "./identity-words";

export const SIGNIN_NOTICE_KEY = "signin";
export const SIGNED_IN_LINE = "You are signed in now.";

/** The row of the tab the bridge state belongs to: a background tab's state
 * arrives under an event target, and the row is written to that tab. */
function currentNotice(): string | null {
  const row = eventScopedTab().chatMessages.find((m) => m.noticeKey === SIGNIN_NOTICE_KEY);
  return row ? row.content : null;
}

/** Called with each bridge state's credential (undefined: not carried). */
export function noteSignInState(credential: string | undefined): void {
  if (credential === undefined || credential === "") return;
  const shown = currentNotice();
  if (isSignedOut(credential)) {
    if (shown !== SIGNED_OUT_LINE) actions.upsertSystemNotice(SIGNIN_NOTICE_KEY, SIGNED_OUT_LINE);
    return;
  }
  if (shown === SIGNED_OUT_LINE) actions.upsertSystemNotice(SIGNIN_NOTICE_KEY, SIGNED_IN_LINE);
}
