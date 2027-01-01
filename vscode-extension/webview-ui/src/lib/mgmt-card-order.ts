/**
 * Where a management card sits in the transcript (review 2026-12-30): at
 * the point it was asked for, so an older "UMRS workflows" card does not
 * end up under a newer command's output. A card remembers the last row
 * there was when it was queued (`after`: that row's id, 0 for an empty
 * transcript). Pure.
 */

export interface CardSlots<C> {
  /** Asked for before any row: above the first one. */
  lead: C[];
  /** Asked for after the row with this id. */
  after: Map<number, C[]>;
  /** No known place (a card from before this rule, or its row is gone): at the end. */
  rest: C[];
}

export function cardSlots<C extends { after?: number }>(entryIds: readonly number[], cards: readonly C[]): CardSlots<C> {
  const known = new Set(entryIds);
  const slots: CardSlots<C> = { lead: [], after: new Map(), rest: [] };
  for (const card of cards) {
    if (card.after === 0) slots.lead.push(card);
    else if (card.after !== undefined && known.has(card.after)) slots.after.set(card.after, [...(slots.after.get(card.after) ?? []), card]);
    else slots.rest.push(card);
  }
  return slots;
}

/** The id of the last row, 0 when there is none. */
export function lastRowId(entries: readonly { id: number }[] | undefined): number {
  return entries && entries.length > 0 ? entries[entries.length - 1].id : 0;
}
