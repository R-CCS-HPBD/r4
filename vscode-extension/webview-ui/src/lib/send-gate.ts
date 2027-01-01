/**
 * Whether the composer may send (review 2026-12-30, D3/D4): while the agent
 * process is not there, a message is not posted and not cleared; the controls
 * that need the agent are disabled with the same reason. Pure, so it is
 * tested without React.
 *
 * 2027-01-01, with task F-16 (`composer-submit.ts`): the text box stays
 * writable in every state, since writing posts nothing. F-16's rule is kept
 * where it acts: `canSubmit` lets nothing reach a stopped or starting agent.
 * Enter and Send on a blocked draft answer with the notice (`submitStep`),
 * so the words here are true in each state: starting and not running have
 * their own placeholder, hint and notice.
 */

export interface SendBlock {
  /** One sentence for the composer's notice row. */
  notice: string;
  /** The `title` of a control that is disabled for this reason. */
  reason: string;
  /** True when Restart is the next step (false: wait). */
  restart: boolean;
  /** The empty text box says this. */
  placeholder: string;
  /** The line under the text box says this. */
  hint: string;
}

import { canSubmit } from './composer-submit';

export { canSubmit, runsDuringReply } from './composer-submit';

const BLOCKS: Record<string, SendBlock> = {
  disconnected: {
    notice: 'Not sent: the agent is not running. Your text is kept. Restart the agent, then send again.',
    reason: 'The agent is not running — press Restart agent',
    restart: true,
    placeholder: 'The agent is not running. You can write here; to send, press Restart agent first.',
    hint: 'The agent is not running: you can write · Restart agent (status line below) starts it',
  },
  connecting: {
    notice: 'Not sent: the agent is still starting. Your text is kept. Send again when the status line reads ready.',
    reason: 'The agent is still starting',
    restart: false,
    placeholder: 'The agent is starting. You can write here; send when the status line reads ready.',
    hint: 'The agent is starting: you can write · send when the status line reads ready',
  },
};

/** Null when the agent can take a message; otherwise why not and what to do. */
export function sendBlock(status: string): SendBlock | null {
  return BLOCKS[status] ?? null;
}

export interface SubmitPlan {
  /** Post the message to the host. */
  post: boolean;
  /** Empty the composer. */
  clear: boolean;
  /** A notice row to show under the composer, if any. */
  notice?: string;
}

/** What Enter/Send does with a non-empty draft under this agent status. */
export function planSubmit(status: string): SubmitPlan {
  const block = sendBlock(status);
  return block ? { post: false, clear: false, notice: block.notice } : { post: true, clear: true };
}

/** What Enter or Send does with the draft now: nothing (empty, or a reply
 * holds it back), the "not sent, your text is kept" notice (no agent to take
 * it), or the send. The notice comes before `canSubmit`, which is false for
 * every status but ready: a blocked draft is answered, never dropped in
 * silence (2027-01-01). */
export function submitStep(body: string, running: boolean, queueing: boolean, status: string): 'nothing' | 'notice' | 'send' {
  if (!body) return 'nothing';
  if (sendBlock(status)) return 'notice';
  return canSubmit(body, running, queueing, status) ? 'send' : 'nothing';
}

/** A draft handed back by the host belongs here when it names no session
 * (the send failed before one existed) or the one on screen. */
export function draftIsForView(restored: { sessionId?: string } | undefined, currentId: string | undefined): boolean {
  if (!restored) return false;
  return !restored.sessionId || restored.sessionId === currentId;
}
