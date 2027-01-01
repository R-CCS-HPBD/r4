/**
 * A tool card's status label and badge (hunt 43, 2026-11-23).
 *
 * A call a Stop cut short ends with status `cancelled`; it used to fall
 * through to the green "Done" badge. It now reads "Stopped" with the warn
 * badge, beside "Running…" (pending), "Failed" (error) and "Done".
 */
export type ToolCardStatus = 'pending' | 'completed' | 'error' | 'cancelled' | 'declined';

const BADGES: Record<ToolCardStatus, { label: string; badge: string }> = {
  pending: { label: 'Running…', badge: 'r4-badge-warn' },
  completed: { label: 'Done', badge: 'r4-badge-ok' },
  error: { label: 'Failed', badge: 'r4-badge-error' },
  cancelled: { label: 'Stopped', badge: 'r4-badge-warn' },
  /** A question the user declined to answer (review 2026-12-30): not "Done". */
  declined: { label: 'Declined', badge: 'r4-badge-warn' },
};

export function toolStatusBadge(status: string): { label: string; className: string } {
  const entry = BADGES[status as ToolCardStatus] ?? BADGES.completed;
  return { label: entry.label, className: `r4-toolcard-badge ${entry.badge}` };
}

/** Counts for a collapsed group of tool cards. */
export function toolGroupCounts(statuses: string[]): { done: number; failed: number; stopped: number; pending: number } {
  const count = (status: string) => statuses.filter((s) => s === status).length;
  const done = count('completed');
  const failed = count('error');
  const stopped = count('cancelled') + count('declined');
  return { done, failed, stopped, pending: statuses.length - done - failed - stopped };
}

/** A group's badge: warn while any call runs or was stopped, error if any failed. */
export function toolGroupBadge(counts: { failed: number; stopped: number; pending: number }): string {
  if (counts.pending + counts.stopped > 0) return 'r4-badge-warn';
  return counts.failed > 0 ? 'r4-badge-error' : 'r4-badge-ok';
}
