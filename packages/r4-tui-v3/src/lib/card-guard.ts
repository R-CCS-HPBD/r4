/**
 * Card guard (UX review 2026-12-30, decision D1): an approval or plan card
 * is never answered by text the person meant for the composer.
 *
 * A key is GUARDED, so it is not an answer, when
 *  - the card appeared less than CARD_GUARD_MS ago (the person had no time
 *    to read it: the key was on its way to the composer), or
 *  - it continues a typing burst: the previous TEXT key (a key the composer
 *    took, or a key a card kept as text) was less than TYPING_GAP_MS ago.
 *
 * The second rule covers a sentence that began before the card ("also
 * check…" while a turn ends in a plan card) and one that began on the card
 * with a letter that is not an answer ("actually wait": the keys after the
 * first text key are text, so the `y` of "actually" approves nothing).
 *
 * A third rule covers a sentence that begins on a card that has been read,
 * with a letter that IS an answer ("you should not", "no stop", "run it
 * later"): the letter waits LETTER_WINDOW_MS, and a printable key inside
 * that window makes both text.
 *
 * Pure but for one module-level record; every function takes the time, so
 * tests drive the clock.
 */

/** A card ignores answer keys for this long after it appears. */
export const CARD_GUARD_MS = 600;
/** Keys closer together than this are one typing burst. */
export const TYPING_GAP_MS = 400;

/** A letter answer (y, n, r, the `a` of "a then Enter") waits this long: a
 * printable key inside the window makes the letter and that key text (the
 * start of a sentence), and nothing is answered. A lone letter answers when
 * the window ends, with no extra key. */
export const LETTER_WINDOW_MS = 350;

/** Run `fn` after `ms`; the returned function cancels it. */
export type LetterTimer = (fn: () => void, ms: number) => () => void;

/** A busy frame can run past the window with the next key already in the
 * terminal's buffer, and a due timer fires before input is read: one more
 * turn of the event loop lets that key come first. */
const realLetterTimer: LetterTimer = (fn, ms) => {
  let last: ReturnType<typeof setImmediate> | undefined;
  const timer = setTimeout(() => {
    last = setImmediate(fn);
  }, ms);
  return () => {
    clearTimeout(timer);
    if (last !== undefined) clearImmediate(last);
  };
};
let letterTimer: LetterTimer = realLetterTimer;

/** Call `fn` when the letter window ends, unless cancelled first. */
export function afterLetterWindow(fn: () => void): () => void {
  return letterTimer(fn, LETTER_WINDOW_MS);
}

/** Tests: drive the letter window by hand (null: the real timer). */
export function setLetterTimerForTests(timer: LetterTimer | null): void {
  letterTimer = timer ?? realLetterTimer;
}

const shownAt = new Map<string, number>();
/** When a key press put the last unread rows of a card's command on
 * screen: allowing waits one more guard (the rows had no time to be read). */
const revealedAt = new Map<string, number>();
let lastTextKeyAt: number | null = null;

/** A printable key went to the composer, or a card kept it as text. */
export function noteTextKey(now: number): void {
  lastTextKeyAt = now;
}

/** The card `id` is on screen from `now` (idempotent per id: a card that
 * re-renders keeps its first time). */
export function cardAppeared(id: string, now: number): void {
  if (!shownAt.has(id)) shownAt.set(id, now);
}

/** The card `id` left the screen. */
export function cardGone(id: string): void {
  shownAt.delete(id);
  revealedAt.delete(id);
}

/** A key press just showed the last rows of the card's command. */
export function cardRevealed(id: string, now: number): void {
  revealedAt.set(id, now);
}

/** Were the last rows of the card's command shown less than CARD_GUARD_MS
 * ago? An allow answer waits (a double press must not allow rows that were
 * on screen for a tenth of a second). */
export function revealGuarded(id: string, now: number): boolean {
  const at = revealedAt.get(id);
  return at !== undefined && now - at < CARD_GUARD_MS;
}

/** Is a typing burst running at `now`? */
export function typingBurst(now: number): boolean {
  return lastTextKeyAt !== null && now - lastTextKeyAt < TYPING_GAP_MS;
}

/** May a key pressed at `now` answer the card `id`? False while guarded.
 * A card nobody announced is treated as just shown (guarded): an answer
 * always needs a card that has been on screen. */
export function cardGuarded(id: string, now: number): boolean {
  const since = shownAt.get(id);
  if (since === undefined) {
    shownAt.set(id, now);
    return true;
  }
  return now - since < CARD_GUARD_MS || typingBurst(now);
}

/** Tests: the person has read every card on screen and is not typing. */
export function settleCardGuardForTests(): void {
  for (const id of shownAt.keys()) shownAt.set(id, Number.NEGATIVE_INFINITY);
  revealedAt.clear();
  lastTextKeyAt = null;
}

/** Tests: forget every card and the typing record. */
export function resetCardGuardForTests(): void {
  shownAt.clear();
  revealedAt.clear();
  lastTextKeyAt = null;
}
