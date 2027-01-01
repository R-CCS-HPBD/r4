/**
 * Where the transcript stands after a scroll event. Pure.
 *
 * A row the user caused or must see (a Stop, a failure, an answered card) is
 * brought to the middle of the view, which can leave tool cards below the
 * fold. That position was set by the view, not by the reader: it stays
 * "pinned" and gets no "New messages" pill, which would be drawn over the
 * very row just shown and would promise unread messages that do not exist
 * (review 2026-12-30, vscode-bridge-rubric-17). Once the reader scrolls away
 * from it the usual rule applies.
 */

/** Closer to the bottom than this: still following the newest content. */
const PINNED_GAP = 40;
/** Farther from the bottom than this: offer the pill. */
const JUMP_GAP = 80;
/** A scroll position within this many pixels of the one the view set is that position. */
const SAME_PLACE = 2;

export interface ScrollStand {
  pinned: boolean;
  showJump: boolean;
  /** The scroll position the view set to show an own row; null once left. */
  ownRowTop: number | null;
}

export function afterScroll(read: { gap: number; top: number }, ownRowTop: number | null): ScrollStand {
  if (ownRowTop !== null && Math.abs(read.top - ownRowTop) <= SAME_PLACE) return { pinned: true, showJump: false, ownRowTop };
  const pinned = read.gap < PINNED_GAP;
  return { pinned, showJump: !pinned && read.gap > JUMP_GAP, ownRowTop: null };
}

/** The part of a transcript entry that decides which row the view shows. */
export interface OwnRowEntry {
  id: number;
  kind?: string;
  role?: string;
  error?: boolean;
  tag?: string;
}

export interface OwnRowTarget {
  id: number;
  /** `nearest`: only as far as needed, so what follows the row stays below it. */
  block: 'center' | 'nearest';
}

function lastUserMessage(entries: readonly OwnRowEntry[]): OwnRowEntry | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i].kind === 'msg' && entries[i].role === 'You') return entries[i];
  }
  return undefined;
}

/**
 * The row the view brings up. While a card waits it is the user's last
 * message (the one the card is about), whatever was written after it: the
 * tool calls are drawn below every row, and a card that opened used to leave
 * only them in what was left of the transcript (review 2026-12-30,
 * vscode-bridge-rubric-15, repair round 2). Otherwise it is the last row
 * when the user caused it or must see it (`forces`).
 */
export function ownRowTarget(entries: readonly OwnRowEntry[], askOpen: boolean, forces: (entry: OwnRowEntry) => boolean): OwnRowTarget | null {
  const asked = askOpen ? lastUserMessage(entries) : undefined;
  if (asked) return { id: asked.id, block: 'nearest' };
  const last = entries[entries.length - 1];
  return last && forces(last) ? { id: last.id, block: 'center' } : null;
}
