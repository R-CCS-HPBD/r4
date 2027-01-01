/**
 * Bounded previous/next navigation over the user turns already in a transcript.
 * Assistant rows inherit a turn for citations and actions, but are not anchors.
 */

export interface TurnNavigationEntry {
  readonly id: number;
  readonly kind: string;
  readonly role?: string;
  readonly turnId?: string;
}

export interface TurnNavigationTarget {
  /** The existing transcript entry id, used by data-own-row in the DOM. */
  readonly id: number;
  readonly turnId: string;
}

export interface TurnNavigationTargets {
  readonly current: TurnNavigationTarget | null;
  readonly previous: TurnNavigationTarget | null;
  readonly next: TurnNavigationTarget | null;
}

function userTurnAnchors(entries: readonly TurnNavigationEntry[]): TurnNavigationTarget[] {
  const anchors: TurnNavigationTarget[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== 'msg' || entry.role !== 'You' || !entry.turnId || seen.has(entry.turnId)) continue;
    seen.add(entry.turnId);
    anchors.push({ id: entry.id, turnId: entry.turnId });
  }
  return anchors;
}

/**
 * Return the current, preceding and following distinct user-turn anchors.
 * With no current id the latest turn is the position (the transcript opens at
 * the bottom). An id no longer present also clamps to the latest turn.
 */
export function turnNavigationTargets(
  entries: readonly TurnNavigationEntry[],
  currentTurnId?: string,
): TurnNavigationTargets {
  const anchors = userTurnAnchors(entries);
  if (anchors.length === 0) return { current: null, previous: null, next: null };
  const requested = currentTurnId ? anchors.findIndex((anchor) => anchor.turnId === currentTurnId) : -1;
  const index = requested < 0 ? anchors.length - 1 : requested;
  return {
    current: anchors[index],
    previous: anchors[index - 1] ?? null,
    next: anchors[index + 1] ?? null,
  };
}

/** Return one adjacent user-turn anchor, or null when that end is reached. */
export function turnNavigationTarget(
  entries: readonly TurnNavigationEntry[],
  currentTurnId: string | undefined,
  direction: 'previous' | 'next',
): TurnNavigationTarget | null {
  const targets = turnNavigationTargets(entries, currentTurnId);
  return direction === 'previous' ? targets.previous : targets.next;
}
