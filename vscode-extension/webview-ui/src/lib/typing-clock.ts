/**
 * When the composer was last typed in. A card that appears while the user is
 * typing must not take the keyboard (review 2026-12-30, decision D1): the
 * composer notes its typing keys here and the cards read it when they mount.
 */

let lastTypedAt: number | null = null;

/** Keys that type or edit text (Enter sends, so it is not typing). */
export function isTypingKey(key: string): boolean {
  return key.length === 1 || key === 'Backspace' || key === 'Delete';
}

export function noteComposerKey(key: string, now: number = Date.now()): void {
  if (isTypingKey(key)) lastTypedAt = now;
}

export function lastComposerKeyAt(): number | null {
  return lastTypedAt;
}
