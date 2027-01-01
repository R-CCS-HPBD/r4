/**
 * What a key does on a waiting card (approval, plan). Pure: no DOM.
 *
 * Review 2026-12-30, decision D1: a card is never answered by text meant for
 * the composer. A key that arrives within ASK_GUARD_MS of the card appearing,
 * or that continues a typing burst begun before it appeared, is typing, not
 * an answer. A standing grant ("always this session", "auto-approve every
 * tool") is never the preselected choice and never taken by one letter: its
 * letter only moves the selection, Enter then confirms. A key with no
 * meaning gets a line naming the keys that answer.
 */

export const ASK_GUARD_MS = 600;

export interface TypingGuard {
  /** When the card appeared. */
  shownAt: number;
  /** The last key that counted as typing; null when nobody was typing. */
  typedAt: number | null;
  /** A typing burst is running across the card's appearance. */
  burst: boolean;
}

/** The guard of a card shown at `shownAt`, given the last composer key. */
export function startGuard(shownAt: number, lastTypedAt: number | null): TypingGuard {
  const burst = lastTypedAt !== null && shownAt - lastTypedAt < ASK_GUARD_MS;
  return { shownAt, typedAt: burst ? lastTypedAt : null, burst };
}

/** True when the composer was typed in so recently that the card must not take focus. */
export function wasTyping(now: number, lastTypedAt: number | null): boolean {
  return lastTypedAt !== null && now - lastTypedAt < ASK_GUARD_MS;
}

/** Is a key at `now` still typing? A guarded key keeps the burst going. */
export function guardKey(guard: TypingGuard, now: number): { guarded: boolean; next: TypingGuard } {
  const early = now - guard.shownAt < ASK_GUARD_MS;
  const inBurst = guard.burst && guard.typedAt !== null && now - guard.typedAt < ASK_GUARD_MS;
  const guarded = early || inBurst;
  return { guarded, next: { shownAt: guard.shownAt, typedAt: guarded ? now : guard.typedAt, burst: guarded } };
}

export interface AskKeySpec<T extends string> {
  /** Keys that answer at once: the narrow answers only. */
  direct: Record<string, T>;
  /** Keys that only move the selection to a standing grant. */
  select: Record<string, T>;
  /** What Enter answers until the selection moves: the narrowest choice. */
  preselected: T;
}

export type AskKeyResult<T extends string> =
  | { kind: 'pass' }
  | { kind: 'typing' }
  | { kind: 'hint' }
  | { kind: 'select'; option: T }
  | { kind: 'answer'; option: T };

export interface AskKeyInput<T extends string> {
  key: string;
  /** Ctrl, Alt or Meta is held: never an answer. */
  modified: boolean;
  guarded: boolean;
  selected: T;
  /** The options this card offers (a fenced approval has no "always"). */
  available: readonly T[];
}

/** Keys the card leaves to the browser: focus moves, scrolling, modifiers. */
const PASS_KEYS = new Set([
  'Tab', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'ContextMenu',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End',
]);

function normalKey(key: string): string {
  return key.length === 1 ? key.toLowerCase() : key;
}

function mapped<T extends string>(map: Record<string, T>, key: string, available: readonly T[]): T | undefined {
  const option = Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
  return option !== undefined && available.includes(option) ? option : undefined;
}

export function askKey<T extends string>(spec: AskKeySpec<T>, input: AskKeyInput<T>): AskKeyResult<T> {
  if (input.modified || PASS_KEYS.has(input.key)) return { kind: 'pass' };
  if (input.guarded) return { kind: 'typing' };
  if (input.key === 'Enter') return { kind: 'answer', option: input.selected };
  const key = normalKey(input.key);
  const direct = mapped(spec.direct, key, input.available);
  if (direct !== undefined) return { kind: 'answer', option: direct };
  const select = mapped(spec.select, key, input.available);
  return select !== undefined ? { kind: 'select', option: select } : { kind: 'hint' };
}

/** A key that types a character (what a guarded card hands to the composer). */
export function isPrintable(key: string): boolean {
  return key.length === 1;
}

export type ApprovalChoice = 'once' | 'always' | 'reject';
export type PlanChoice = 'execute_auto' | 'execute_ask' | 'keep_planning';

export const APPROVAL_KEYS: AskKeySpec<ApprovalChoice> = {
  direct: { y: 'once', n: 'reject', Escape: 'reject' },
  select: { a: 'always' },
  preselected: 'once',
};

export const PLAN_KEYS: AskKeySpec<PlanChoice> = {
  direct: { m: 'execute_ask', n: 'keep_planning', Escape: 'keep_planning' },
  select: { a: 'execute_auto' },
  preselected: 'execute_ask',
};

const APPROVAL_KEY_TEXT: Record<ApprovalChoice, string> = {
  once: 'Enter or y: allow once',
  always: 'a, then Enter: always this session',
  reject: 'n or Esc: reject',
};

/** Every key that answers an approval card with these options. */
export function approvalKeysLine(options: readonly ApprovalChoice[]): string {
  return options.map((option) => APPROVAL_KEY_TEXT[option]).join(' · ');
}

export const PLAN_KEYS_LINE = 'Enter or m: run, asking for each tool · n or Esc: keep planning · a, then Enter: run and auto-approve every tool';

/** What the card says once a standing grant is selected but not yet confirmed. */
export const SELECTED_LINE: Partial<Record<ApprovalChoice | PlanChoice, string>> = {
  always: 'Selected: always this session. Press Enter to allow this tool for the rest of the session · y: once only · n or Esc: reject',
  execute_auto: 'Selected: run and auto-approve every tool. Press Enter to run without asking again · m: ask for each tool · n or Esc: keep planning',
};

/** The line under a card's buttons: the pending selection, a missed key, or the keys.
 * A missed key never changes what Enter does, so the line that follows it is
 * the one for the selection as it stands (a selected standing grant included). */
export function askStateLine(keysLine: string, selectedLine: string | undefined, missedKey: string | null): string {
  const keys = selectedLine ?? keysLine;
  return missedKey === null ? keys : `"${missedKey}" does not answer this. ${keys}`;
}

// ── The line under a card at two sizes, and where the keyboard is ───────────

/** One line of a card: its full wording, and fewer words for the narrowest
 * side bar (review 2026-12-30, D1/D7: fewer words, never fewer keys). */
export interface CardLine {
  long: string;
  short: string;
}

const APPROVAL_KEY_SHORT: Record<ApprovalChoice, string> = {
  once: 'Enter/y: once',
  always: 'a, Enter: always',
  reject: 'n/Esc: reject',
};

const PLAN_KEYS_SHORT = 'Enter/m: run, ask each · n/Esc: keep planning · a, Enter: auto-approve';

const SELECTED_SHORT: Partial<Record<ApprovalChoice | PlanChoice, string>> = {
  always: 'Selected: always. Enter: allow for this session · y: once · n/Esc: reject',
  execute_auto: 'Selected: auto-approve. Enter: run, never ask · m: ask each · n/Esc: keep planning',
};

export function approvalKeys(options: readonly ApprovalChoice[]): CardLine {
  return { long: approvalKeysLine(options), short: options.map((option) => APPROVAL_KEY_SHORT[option]).join(' · ') };
}

export const PLAN_KEYS_BOTH: CardLine = { long: PLAN_KEYS_LINE, short: PLAN_KEYS_SHORT };

/** `askStateLine` at both sizes. */
export function askStateLines(keys: CardLine, selected: ApprovalChoice | PlanChoice, missedKey: string | null): CardLine {
  const short = SELECTED_SHORT[selected] ?? keys.short;
  return {
    long: askStateLine(keys.long, SELECTED_LINE[selected], missedKey),
    short: missedKey === null ? short : `"${missedKey}": not an answer. ${short}`,
  };
}

export const TOO_SOON_LINE: CardLine = {
  long: 'A key pressed just as this appeared was not taken as an answer.',
  short: 'That key came too soon: not taken as an answer.',
};

export const QUESTION_KEYS: CardLine = {
  long: 'Enter: send your answer · Esc: decline (with text typed, Esc clears it first)',
  short: 'Enter: send · Esc: decline (clears typed text first)',
};

/** Where the keyboard is, as one card sees it. */
export type KeyboardPlace = 'here' | 'typing' | 'away' | 'later';

/**
 * A card's key line is true only while the card has the keyboard (decision
 * D8). `typing`: it stood back because the user is typing. `away`: focus is
 * outside it (the message box, the transcript). `later`: it is not the first
 * card, which Shift+Tab does not reach directly.
 */
export function keyboardPlace(seen: { inCard: boolean; first: boolean; typing: boolean }): KeyboardPlace {
  if (seen.inCard) return 'here';
  if (!seen.first) return 'later';
  return seen.typing ? 'typing' : 'away';
}

export const AWAY_LINE: Record<Exclude<KeyboardPlace, 'here'>, CardLine> = {
  typing: {
    long: 'You are typing, so this card did not take the keyboard. Press Shift+Tab or click it to answer.',
    short: 'Typing: press Shift+Tab or click this card to answer.',
  },
  away: {
    long: 'The keyboard is not on this card. Press Shift+Tab or click it to answer.',
    short: 'Not on this card: press Shift+Tab or click it to answer.',
  },
  later: {
    long: 'The keyboard is not on this card. Click it, or press Tab from the card above until this one is outlined, to answer.',
    short: 'Not on this card: click it or Tab to it to answer.',
  },
};

/** The line under a card: where the keyboard is when it is not here, else the card's state. */
export function cardLine(place: KeyboardPlace, tooSoon: boolean, state: CardLine): CardLine {
  if (place !== 'here') return AWAY_LINE[place];
  return tooSoon ? TOO_SOON_LINE : state;
}

export type QuestionKeyStep = 'pass' | 'too-soon' | 'clear' | 'decline' | 'send';

/** Enter and Esc in a question card's answer box. Neither answers inside the
 * typing guard; Esc clears typed text before it declines; Enter with nothing
 * typed sends nothing. */
export function questionKey(input: { key: string; guarded: boolean; text: string }): QuestionKeyStep {
  if (input.key !== 'Enter' && input.key !== 'Escape') return 'pass';
  if (input.guarded) return 'too-soon';
  if (input.key === 'Enter') return input.text.trim() ? 'send' : 'pass';
  return input.text ? 'clear' : 'decline';
}
