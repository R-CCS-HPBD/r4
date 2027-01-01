/** The commands the host answers while a reply runs (bridge-agent-host
 * `send`): /stop cancels the reply, /btw asks a side question. */
export function runsDuringReply(body: string): boolean {
  return /^\/(stop\s*$|btw(\s|$))/i.test(body.trim());
}

/** Whether Enter/Send may post `body` now. A disconnected or starting agent
 * cannot take a turn; while a connected reply runs, bridge messages queue and
 * slash commands wait, except the two that are meant for a running reply. */
export function canSubmit(body: string, running: boolean, queueing: boolean, status = 'ready'): boolean {
  if (status !== 'ready' || !body) return false;
  if (!running) return true;
  return queueing && (!body.startsWith('/') || runsDuringReply(body));
}
