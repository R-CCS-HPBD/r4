/**
 * "Recent in <project>" on the idle screen (task s5-06, plan mockup 80-A):
 * the listed sessions as the core's `RecentSession` rows. The core draws
 * them (`ThreadUi.recent`, packages/r4-console-core/src/render/chrome.ts).
 * Pure.
 */

import type { RecentSession } from "./render-kit";
import { entryDetail, entryStateKey } from "./entry";
import { type SessionEntry, IDLE_RECENT_CAP } from "./types";

export interface RecentOptions {
  /** The session on screen: it is not listed below itself. "" when none. */
  currentId: string;
  /** The project on screen; "" when unknown. */
  project: string;
  /** At most this many rows; default `IDLE_RECENT_CAP`. 0 or less: none. */
  cap?: number;
}

function listed(entry: SessionEntry, opts: RecentOptions): boolean {
  if (entry.id === opts.currentId || entry.archived) return false;
  return opts.project === "" || entry.project === "" || entry.project === opts.project;
}

function newestFirst(left: SessionEntry, right: SessionEntry): number {
  if (left.updatedAt === undefined) return right.updatedAt === undefined ? 0 : 1;
  if (right.updatedAt === undefined) return -1;
  return right.updatedAt - left.updatedAt || 0;
}

function recentRow(entry: SessionEntry): RecentSession {
  const row: RecentSession = { title: entry.title, state: entryStateKey(entry), detail: entryDetail(entry) };
  if (entry.updatedAt !== undefined) row.at = entry.updatedAt;
  return row;
}

/**
 * The recent sessions of the idle screen.
 *
 * Left out: the entry whose id is `currentId`; archived entries; and, when
 * `project` is not "", an entry of another project (an entry whose own
 * `project` is "" stays: it names none).
 *
 * Order: `updatedAt` descending; an entry without `updatedAt` last; ties
 * and entries without a time keep the order of `entries`. Then the first
 * `cap` rows.
 *
 * One row: `title` is the entry's; `state` is `entryStateKey(entry)`;
 * `detail` is `entryDetail(entry)`; `at` is `updatedAt`, and the key `at`
 * is absent (not `undefined`) when the entry has no time.
 */
export function recentSessions(entries: readonly SessionEntry[], opts: RecentOptions): RecentSession[] {
  const cap = opts.cap ?? IDLE_RECENT_CAP;
  if (cap <= 0) return [];
  return [...entries]
    .filter((entry) => listed(entry, opts))
    .sort(newestFirst)
    .slice(0, cap)
    .map(recentRow);
}
