/**
 * The words of the waiting cards and of what they leave in the transcript
 * (review 2026-12-30: vscode-bridge-rubric-06, -16, -17). Pure: no DOM.
 *
 * A card shows what is approved exactly (a command keeps its line breaks);
 * the transcript records what the user allowed, refused, declined or chose;
 * a failed turn is one sentence, its raw detail, and a next step.
 */

/** Plain names of the tools a researcher is asked about; the id stays secondary. */
const TOOL_LABELS: Record<string, string> = {
  shell_exec: 'Run a shell command',
  python_exec: 'Run Python code',
  file_write: 'Write a file',
  file_edit: 'Edit a file',
  ask_user: 'Question from the agent',
};

export function toolLabel(tool: string): string {
  return TOOL_LABELS[tool] ?? tool;
}

/** True when the plain label differs from the id (the id is then shown beside it). */
export function hasPlainLabel(tool: string): boolean {
  return tool in TOOL_LABELS;
}

export interface AskBody {
  /** One line of prose before the command ("" when there is none). */
  lead: string;
  /** Text shown verbatim, line breaks kept ("" when the ask is prose only). */
  command: string;
}

const LEAD_MAX = 48;

/** Split "Run shell command: <command>" into its lead and the exact command.
 * A description of several lines without such a lead is all command. */
export function askBody(description: string): AskBody {
  const text = description.replace(/\r\n/g, '\n');
  const newline = text.indexOf('\n');
  const firstLine = newline < 0 ? text : text.slice(0, newline);
  const colon = firstLine.indexOf(': ');
  if (colon > 0 && colon <= LEAD_MAX) return { lead: text.slice(0, colon), command: text.slice(colon + 2) };
  return newline < 0 ? { lead: text, command: '' } : { lead: '', command: text };
}

/** Lines of a command shown before "Show all N lines". */
export const COMMAND_PREVIEW_LINES = 12;

export function commandPreview(command: string, expanded: boolean): { text: string; total: number; clipped: boolean } {
  const lines = command.split('\n');
  const clipped = !expanded && lines.length > COMMAND_PREVIEW_LINES;
  return { text: clipped ? lines.slice(0, COMMAND_PREVIEW_LINES).join('\n') : command, total: lines.length, clipped };
}

const RECORD_MAX = 120;

/** The first line of what was asked, with how much more there was. */
function subject(text: string): string {
  const lines = text.trim().split('\n');
  const first = lines[0].length > RECORD_MAX ? `${lines[0].slice(0, RECORD_MAX - 1)}…` : lines[0];
  return lines.length > 1 ? `${first} … (${lines.length} lines)` : first;
}

const DECISION_WORDS: Record<string, string> = {
  once: 'You allowed once',
  always: 'You allowed for the rest of this session',
  reject: 'You refused',
};

/** The transcript line for an answered approval; null for one nobody answered (a Stop closed it). */
export function approvalRecord(ask: { tool: string; description: string; path?: string }, decision: string): string | null {
  const words = DECISION_WORDS[decision];
  if (!words) return null;
  const body = askBody(ask.description);
  const what = subject(body.command || ask.path || body.lead);
  return `${words}: ${toolLabel(ask.tool)}${what ? ` — ${what}` : ''}`;
}

/** The transcript line for a question card; null when it closed unanswered by the user. */
export function questionRecord(question: string, outcome: string | undefined, answer: string | undefined): string | null {
  if (outcome === 'declined') return `You declined to answer: ${subject(question)}`;
  if (outcome === 'answered') return `You answered "${subject(answer ?? '')}" to: ${subject(question)}`;
  return null;
}

const PLAN_WORDS: Record<string, string> = {
  execute_ask: 'You chose: run the plan, asking before each tool',
  execute_auto: 'You chose: run the plan and auto-approve every tool',
  keep_planning: 'You chose: keep planning. Nothing was run; say what to change in the plan',
};

/** The transcript line for an answered plan card; null when the plan went away by itself. */
export function planRecord(action: string | undefined): string | null {
  return (action && PLAN_WORDS[action]) || null;
}

/** A reply this short is not a plan: after a typed revision the agent may
 * answer with one line (a notice, a question), while Enter still runs the
 * plan before it. The earlier plan is then shown open, not one click away. */
const NOTICE_MAX = 200;

export function earlierPlanOpen(latest: string): boolean {
  const text = latest.trim();
  return !text.includes('\n') && text.length <= NOTICE_MAX;
}

export interface FailureParts {
  /** One plain sentence: what failed. */
  headline: string;
  /** The rest of the message as it came (advice lines, raw detail). */
  detail: string;
}

/** A failed turn's message: its first line is the sentence, the rest is detail. */
export function failureParts(message: string): FailureParts {
  const lines = message.trim().split('\n');
  const first = lines[0].trim();
  const headline = /^(the turn|the agent|r4)\b/i.test(first) ? first : `The turn failed: ${first}`;
  const detail = lines.slice(1).map((line) => line.replace(/^\s*→\s*/, '').trimEnd()).filter(Boolean).join('\n');
  return { headline, detail };
}

/** Transcript entry tags of this module's rows (the store writes them, the view reads them). */
export const TAG_STOPPED = 'turnStopped';
export const TAG_FAILED = 'turnFailed';
export const TAG_ASK_RECORD = 'askRecord';
export const TAG_PLAN_CHOICE = 'planChoice';

export const STOPPED_TEXT = 'Stopped. The reply above is incomplete.';
export const STOPPED_EMPTY_TEXT = 'Stopped before the agent replied.';

/** Rows the user caused or must see: the transcript scrolls to them even when it was scrolled up. */
export function forcesScroll(entry: { role?: string; error?: boolean; tag?: string } | undefined): boolean {
  if (!entry) return false;
  return entry.role === 'You' || Boolean(entry.error) || entry.tag === TAG_STOPPED || entry.tag === TAG_ASK_RECORD || entry.tag === TAG_PLAN_CHOICE;
}

/** The footer's short pointer to a failure that is written out in the transcript. */
export const FOOTER_FAILED_TEXT = 'Last turn failed: see the message in the chat';

/** The footer's pointer to another error written out in the transcript (an
 * export that failed, a command refused while a turn runs): no turn failed. */
export const FOOTER_ERROR_TEXT = 'Error: see the message in the chat';

export interface FooterError {
  lastError?: string;
  lastErrorSession?: string;
  /** The error was a turn's failure, not another action's. */
  lastErrorTurn?: boolean;
}

/** What the footer says about the last error: the error itself when no chat
 * row on screen carries it, else a pointer that says what kind it was (D4). */
export function footerErrorText(error: FooterError, currentId: string | null | undefined): string | undefined {
  if (!error.lastError) return undefined;
  if (!error.lastErrorSession || error.lastErrorSession !== currentId) return error.lastError;
  return error.lastErrorTurn ? FOOTER_FAILED_TEXT : FOOTER_ERROR_TEXT;
}

export const RETRY_HINT_TEXT = 'Your message goes back into the message box; nothing is sent until you press Enter.';
export const RETRY_BUSY_TEXT = 'The message box already has text: send or clear it first, then press this again.';

/** What "Edit and send again" does given what the message box holds: it
 * never overwrites a draft (D3) and never does nothing without saying so. */
export function retryStep(composerText: string, retryText: string): 'restore' | 'focus' | 'busy' {
  const held = composerText.trim();
  if (!held) return 'restore';
  return held === retryText.trim() ? 'focus' : 'busy';
}

/** Over the plan card's text once the plan was discussed after it was proposed. */
export const PLAN_LATEST_TEXT = "The agent's latest reply (the revised plan, or its question about the plan):";

export function earlierPlanLabel(count: number): string {
  return count === 1 ? 'Earlier plan' : `Earlier replies about this plan (${count})`;
}
