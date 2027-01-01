/**
 * The line under the composer's textarea: when it shows, and what the "agent
 * is not running" line says at each moment (review 2026-12-30, D3/D6: the
 * cause the host gave and the step that works, also after Restart was
 * pressed and did not help). Pure, so it is tested without React.
 */
import { sendBlock, type SendBlock } from './send-gate';

/** A line about the draft `forText`. `offer` is a command name Tab would put
 * in; `blocked` marks the "agent is not running" line; `restarted` says its
 * Restart button was pressed. */
export interface Notice {
  forText: string;
  text: string;
  offer?: string;
  blocked?: boolean;
  restarted?: boolean;
}

/**
 * The notice to show now. It goes when the draft changes; the "agent is not
 * running" line also goes when the agent is back; a line about the slash list
 * goes when the highlight moves (its advice and its offer were for the
 * option that was highlighted then).
 */
export function visibleNotice(notice: Notice | null, text: string, block: SendBlock | null, slashMoved: boolean): Notice | null {
  if (!notice || notice.forText !== text) return null;
  if (notice.blocked) return block ? notice : null;
  return slashMoved ? null : notice;
}

function sentence(text: string | undefined): string {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return '';
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function notRunningText(cause: string, restarted: boolean): string {
  if (restarted) return `Still not running. ${cause || 'The agent did not start.'} Your text is kept.`;
  return cause ? `Not sent: your text is kept. ${cause}` : (sendBlock('disconnected')?.notice ?? '');
}

/**
 * What the "agent is not running" line says under this status. `lastError`
 * is the host's own account (it names the remedy, such as the setting to
 * change), so it is repeated here where it wraps instead of being clipped in
 * the footer.
 */
export function blockedNoticeText(status: string, lastError: string | undefined, restarted: boolean): string {
  if (status === 'connecting') {
    return restarted ? 'Starting the agent… Your text is kept.' : (sendBlock('connecting')?.notice ?? '');
  }
  return notRunningText(sentence(lastError), restarted);
}
