/**
 * The words shell2 uses for the states of its connection (UX review
 * 2026-12-30, decisions D4 and D6): one word per state, on every screen.
 *
 * - `offline`: the console was started with no backend (`--demo`,
 *   `R4_TUI_BACKEND=offline`). Until then one state had four names (`demo`,
 *   `no backend`, `offline`, `no bridge`).
 * - `agent stopped`: the local agent process ended (the footer said
 *   `✗ bridge down`, a word no screen explains).
 *
 * The core styles a footer exception by how it starts
 * (`r4-console-core/src/render/chrome.ts` `EXCEPTION_ORDER`): `offline` is
 * named there; a string it does not name is drawn as a failure too.
 */

import { SEP } from "../../../../r4-console-core/src/render/index";

/** The footer's word for a console with no backend. */
export const OFFLINE = "offline";
/** The footer's word for a local agent process that ended. */
export const AGENT_STOPPED = "✗ agent stopped";
/** The same on the Thread's footer, where Enter on an empty line restarts
 * it: the key is part of the word, so a narrow footer cannot drop it (at
 * 80 columns the footer kept the model and dropped `enter restart`). A
 * page's footer says `AGENT_STOPPED` alone: Enter is the page's there. */
export const AGENT_STOPPED_KEYED = `${AGENT_STOPPED}${SEP}enter restarts it`;
/** The same in fewer words, for a footer too narrow to keep `? help`
 * beside the long one (review of 2026-12-31: at 60 and 40 columns the
 * help key left the row). Fewer words, never fewer keys: Enter is named
 * in each. Widest first. */
export const AGENT_STOPPED_NARROW: readonly string[] = [`${AGENT_STOPPED}${SEP}enter restarts`, `✗ stopped${SEP}enter restarts`, "✗ enter restarts agent"];
/** Said once when the agent process ends; it stays until a key. */
export const AGENT_STOPPED_NOTICE = `✗ the local agent stopped${SEP}press Enter on an empty line to start it again`;
/** Enter on an empty line while the agent is stopped. */
export const AGENT_RESTARTING = "starting the agent again";
/** A message typed while the agent is stopped. */
export const QUEUED_FOR_RESTART = "starting the agent again: the message is sent when it is up";
/** What to do about `offline`, on the first screen and after a refused send. */
export const OFFLINE_NEXT = "quit and start r4 again with a backend";
/** Enter on a message with no backend: the draft stays in the composer. */
export const OFFLINE_REFUSED = `✗ offline: not sent${SEP}your text is kept. To chat, ${OFFLINE_NEXT}`;
/** Why a read or a command fails with no backend. */
export const OFFLINE_NEEDS = "not available offline";
/** A read while the agent is stopped or still starting. */
export const AGENT_NOT_UP = "the agent is not running";

/** A failure that no retry can change: there is no backend to ask. */
export function isOfflineError(text: string): boolean {
  return text.includes(OFFLINE_NEEDS);
}

const NO_MODE_CHANGE: Readonly<Record<string, string>> = {
  offline: "the console is offline",
  down: "the agent stopped (Enter on an empty line starts it again)",
  starting: "the agent is still starting",
};

/** Shift+Tab while the mode cannot change: why, in the same words. */
export function modeUnchanged(status: string): string {
  return `mode unchanged: ${NO_MODE_CHANGE[status] ?? "no session yet"}`;
}
