/**
 * The R4 backend process (the bridge) stopping and starting again, said in
 * words (UX review 2026-12-30, tui-classic-rubric-17): the only sign was a
 * "!" after the tab title that never went away, and when the new process
 * did not know the conversation nothing said so. Pure state + wording; the
 * store writes the rows.
 */

/** Tabs whose backend stopped and has not started again: the session id
 * the tab had when it stopped. */
const stopped = new Map<string, string>();

export function noteBridgeExit(tabId: string, sessionId: string): void {
  stopped.set(tabId, sessionId);
}

/** The session id at the stop, once: null when that tab's backend had not
 * stopped (a first start, a /connect reconnect). */
export function takeBridgeExit(tabId: string): string | null {
  const sessionId = stopped.get(tabId);
  if (sessionId === undefined) return null;
  stopped.delete(tabId);
  return sessionId;
}

export function resetBridgeExits(): void {
  stopped.clear();
}

export const BRIDGE_STOPPED_TEXT =
  "✗ The R4 backend process stopped. Nothing you typed is lost: your next message starts it again. " +
  "If it does not come back, /logs shows the details.";

/** What the restart kept. A new session id means the new process does not
 * know the earlier messages of the tab. */
export function bridgeRestartText(before: string, after: string): string {
  if (before && after && before === after) {
    return "R4 backend restarted. This conversation continues.";
  }
  return (
    "⚠ R4 backend restarted with a new session: it does not know the earlier messages of this tab. " +
    "They stay on screen; /sessions lists saved sessions you can resume."
  );
}

/** A message that failed before anything came back goes to the composer. */
export const TEXT_RETURNED_NOTICE = "your message was not answered: it is back in the composer, Enter sends it again";
