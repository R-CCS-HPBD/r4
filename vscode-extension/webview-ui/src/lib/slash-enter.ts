/**
 * What Enter does while the slash popup is open, and what the hint line under
 * the composer says (review 2026-12-30, D2: Enter runs exactly what is typed
 * or highlighted; a prefix is never run as its nearest match; the hint is
 * true). Pure, so it is tested without React.
 */
import { nearestSlash } from './mgmt-slash';
import { runsDuringReply, sendBlock } from './send-gate';

export type SlashEnter = { kind: 'send' } | { kind: 'complete'; name: string } | { kind: 'suggest'; name: string };

/** The command name typed so far (`/Work` → `work`), '' when not a slash line. */
export function typedSlashName(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return '';
  return (trimmed.slice(1).split(/\s+/)[0] ?? '').toLowerCase();
}

/**
 * Enter with the popup open on `matches`.
 * - the user moved the highlight with the arrows: complete the highlighted name;
 * - the typed text is exactly a command: send it (never a longer command);
 * - otherwise: suggest the highlighted name, change nothing.
 */
export function slashEnter(text: string, matches: readonly { name: string }[], index: number, userMoved: boolean): SlashEnter {
  const typed = typedSlashName(text);
  const highlighted = matches[index]?.name ?? '';
  if (userMoved && highlighted && highlighted !== typed) return { kind: 'complete', name: highlighted };
  if (typed && matches.some((m) => m.name === typed)) return { kind: 'send' };
  return { kind: 'suggest', name: highlighted };
}

/** The one-line answer to an Enter that did not run the line: what is near,
 * and the two keys that go on (Tab takes the offer, Enter again sends the
 * text exactly as typed, so a name this catalog lacks can still be sent). */
export function didYouMean(text: string, name: string): string {
  const typed = typedSlashName(text);
  if (!typed) return 'Type a command name, or choose one with ↑↓ and press Enter.';
  return `No command /${typed}. Did you mean /${name}? Tab completes it; Enter again sends /${typed} as typed.`;
}

/** The line with its command name replaced by `name` (arguments kept). */
export function withSlashName(text: string, name: string): string {
  const rest = text.trim().replace(/^\/\S*/, '');
  return `/${name}${rest || ' '}`;
}

/**
 * A slash line whose name the catalog does not have but nearly has
 * (`/workflw`): the nearest name, to offer instead of sending. Null when the
 * line is not a slash line, the name is known, the catalog is not loaded, or
 * nothing is near (the host then answers as before).
 */
export function unknownSlash(body: string, names: readonly string[]): string | null {
  const typed = typedSlashName(body);
  if (!typed || names.length === 0 || names.includes(typed)) return null;
  return nearestSlash(typed, names);
}

export interface HintState {
  /** The agent cannot take a message (see send-gate). */
  blocked: boolean;
  /** Why not, in the hint's words (send-gate `hint`): starting and not
   * running read differently. Absent: the not-running line. */
  blockedHint?: string;
  running: boolean;
  /** The backend queues a message typed while a reply runs. */
  queueing: boolean;
  /** Enter's meaning while the slash popup is open; null when it is closed. */
  slash: SlashEnter | null;
  /** The "did you mean" question is on screen: Enter now sends as typed. */
  offered?: boolean;
  /** One Esc armed the rewind offer. */
  escArmed: boolean;
  /** The rewind question is on screen. */
  rewindOffer: boolean;
}

const NEW_LINE = 'Shift+Enter for a new line';
const NOT_RUNNING_HINT = sendBlock('disconnected')?.hint ?? '';

/** The hint while Enter would only offer a name: it says what Enter does
 * (first the question, then, once the question is on screen, the send). */
function suggestHint(name: string, typed: string, offered: boolean): string {
  if (!name) return '↑↓ choose · Esc closes the list';
  if (!typed) return `↑↓ choose, then Enter · Tab completes /${name} · Esc closes the list`;
  if (offered) return `Enter sends /${typed} as typed · Tab completes /${name}`;
  return `Enter: did you mean /${name}? · Tab completes it · ↑↓ choose · Esc closes the list`;
}

function slashHint(slash: SlashEnter, text: string, offered: boolean): string {
  if (slash.kind === 'send') return `Enter runs /${typedSlashName(text)} · ${NEW_LINE}`;
  if (slash.kind === 'complete') return `Enter completes /${slash.name} · Tab completes · Esc closes the list`;
  return suggestHint(slash.name, typedSlashName(text), offered);
}

function runningHint(queueing: boolean, text: string): string {
  if (queueing && runsDuringReply(text)) return `Enter runs /${typedSlashName(text)} now · Esc stops the reply`;
  return queueing ? `Enter queues the message for after this reply · Esc stops the reply` : 'A reply is running: Esc stops it';
}

/** A slash command that Enter would send, typed while a reply runs: it
 * waits (send-gate `canSubmit`), unless it is one meant for a running reply. */
function heldByReply(state: HintState, text: string): boolean {
  if (!state.running || !typedSlashName(text)) return false;
  if (state.queueing && runsDuringReply(text)) return false;
  return state.slash === null || state.slash.kind === 'send' || Boolean(state.offered);
}

/** `/stop` typed while a reply runs on a backend that cannot take it now:
 * "it can run when the reply ends" is not what the user means, so the hint
 * is the plain one, which names the key that stops the reply. */
function stopWithoutQueue(state: HintState, text: string): boolean {
  return state.running && !state.queueing && typedSlashName(text) === 'stop';
}

/** The hint under the composer: every key it names works in this state. */
export function composerHint(state: HintState, text: string): string {
  if (state.rewindOffer) return 'Enter rewinds · Esc cancels';
  if (state.blocked) return state.blockedHint ?? NOT_RUNNING_HINT;
  if (stopWithoutQueue(state, text)) return runningHint(false, text);
  if (heldByReply(state, text)) return `A reply is running: /${typedSlashName(text)} can run when it ends · Esc stops the reply`;
  if (state.slash) return slashHint(state.slash, text, Boolean(state.offered));
  if (state.running) return runningHint(state.queueing, text);
  if (state.escArmed) return 'Esc again: rewind the conversation…';
  return `Enter to send · ${NEW_LINE}`;
}
