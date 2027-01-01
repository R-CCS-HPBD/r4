/**
 * The sidebar's session groups (plan section 5: "sessions grouped Needs
 * you / Working / Recent with the pending question text"). Pure.
 * Task ux-w2-04.
 *
 * Two sources:
 *
 * - Sessions the app follows (their op stream is open or was): in the
 *   ViewState, with live counts and the pending question. Their rows come
 *   from console-ui's `sessionRows(view, options)`; never re-derive them.
 * - The server's list (`GET /sessions`, lib/api.ts): every session of the
 *   user, followed or not, without counts or questions.
 */

import { NO_TITLE, SESSION_GROUP_TITLES, sessionRows, sessionView } from "../ui";
import type { SessionGroup, SessionListOptions, SessionRow, ViewState } from "../ui";
import type { SessionSummary } from "../types";
import { awaitsSnapshot } from "./thread";

const GROUP_ORDER: readonly SessionGroup["id"][] = ["needs", "working", "recent"];

/** The row of a listed session the app does not follow. */
export function summaryRow(summary: SessionSummary, currentSid?: string): SessionRow {
  // Fields:
  //   sid: summary.sid; title: summary.title, or "New conversation" when it is ""
  //   after trim; project: ""; group: "working" when summary.state is
  //   "ongoing", else "recent"; running: 0; needsYou: 0; counts: "";
  //   no `question` key; lastAt: summary.updatedAt;
  //   current: summary.sid === currentSid.
  return {
    sid: summary.sid,
    title: summary.title.trim() === "" ? NO_TITLE : summary.title,
    project: "",
    group: summary.state === "ongoing" ? "working" : "recent",
    running: 0,
    needsYou: 0,
    counts: "",
    lastAt: summary.updatedAt,
    current: summary.sid === currentSid,
  };
}

function withListedTime(row: SessionRow, summaries: readonly SessionSummary[]): SessionRow {
  if (row.lastAt !== 0) return row;
  const summary = summaries.find((candidate) => candidate.sid === row.sid);
  return summary === undefined ? row : { ...row, lastAt: summary.updatedAt };
}

function listedRows(summaries: readonly SessionSummary[], followed: ReadonlySet<string>, currentSid?: string): SessionRow[] {
  const seen = new Set<string>();
  const rows: SessionRow[] = [];
  for (const summary of summaries) {
    if (summary.state === "archived" || followed.has(summary.sid) || seen.has(summary.sid)) continue;
    seen.add(summary.sid);
    rows.push(summaryRow(summary, currentSid));
  }
  return rows;
}

function matches(row: SessionRow, filter: string): boolean {
  const text = filter.trim().toLowerCase();
  if (text === "") return true;
  return [row.title, row.project, row.question ?? ""].some((field) => field.toLowerCase().includes(text));
}

function byNewest(a: SessionRow, b: SessionRow): number {
  if (a.lastAt !== b.lastAt) return b.lastAt - a.lastAt;
  return a.sid > b.sid ? 1 : a.sid < b.sid ? -1 : 0;
}

/**
 * The groups, in the order needs, working, recent; a group with no rows is
 * left out; titles from `SESSION_GROUP_TITLES`.
 *
 * 1. Followed rows: `sessionRows(view, { currentSid })` (console-ui),
 *    without the sessions known only by id (lib/thread.ts `awaitsSnapshot`:
 *    the address was opened and no snapshot came yet, or never will). Such
 *    a session is no row of its own: it shows as its listed row when the
 *    server lists it, and not at all when it does not (UX review
 *    2026-12-30, web-next-rubric-04: a missing session is not a "new
 *    session" with Archive). When a followed row's `lastAt` is 0 and a
 *    summary has its sid, the row takes that summary's `updatedAt`. A
 *    followed session the list calls `archived` is no row here: it is one
 *    of `archivedRows`.
 * 2. Listed rows: `summaryRow(s, currentSid)` for each summary whose sid is
 *    not followed and whose `state` is not `archived`. A sid listed twice
 *    gives one row (the first).
 * 3. Filter (`options.filter`): case-insensitive substring of title,
 *    project or question; "" or blanks keep every row.
 * 4. Inside a group: `lastAt` descending, then `sid` ascending.
 */
export function sidebarGroups(view: ViewState, summaries: readonly SessionSummary[], options: SessionListOptions = {}): SessionGroup[] {
  const archivedSids = new Set(summaries.filter(isArchived).map((summary) => summary.sid));
  const followed = sessionRows(view, { currentSid: options.currentSid })
    .filter((row) => !awaitsSnapshot(sessionView(view, row.sid)) && !archivedSids.has(row.sid))
    .map((row) => withListedTime(row, summaries));
  const followedSids = new Set(followed.map((row) => row.sid));
  const listed = listedRows(summaries, followedSids, options.currentSid);
  const rows = [...followed, ...listed].filter((row) => matches(row, options.filter ?? ""));
  return GROUP_ORDER.flatMap((id) => {
    const group = rows.filter((row) => row.group === id).sort(byNewest);
    return group.length === 0 ? [] : [{ id, title: SESSION_GROUP_TITLES[id], rows: group }];
  });
}

function isArchived(summary: SessionSummary): boolean {
  return summary.state === "archived";
}

/**
 * The archived conversations, newest first: where an archived
 * conversation is found again (UX review 2026-12-30, web-next-rubric-15).
 *
 * - One row per summary whose `state` is `archived` (`summaryRow`; a sid
 *   listed twice gives one row).
 * - One row per entry of `here` (sid → title: what was archived on this
 *   page) that the list does not name as archived: the list may not have
 *   been read again yet, or the server may leave archived rows out.
 * - `options.filter` as in `sidebarGroups`.
 */
export function archivedRows(
  summaries: readonly SessionSummary[],
  here: ReadonlyMap<string, string>,
  options: SessionListOptions = {},
): SessionRow[] {
  const rows = new Map<string, SessionRow>();
  for (const summary of summaries) {
    if (isArchived(summary) && !rows.has(summary.sid)) rows.set(summary.sid, summaryRow(summary, options.currentSid));
  }
  for (const [sid, title] of here) {
    if (!rows.has(sid)) rows.set(sid, summaryRow({ sid, title, state: "archived", venue: "", updatedAt: 0 }, options.currentSid));
  }
  return [...rows.values()].filter((row) => matches(row, options.filter ?? "")).sort(byNewest);
}

/** How many conversations are looked at in the background at most. They
 * are looked at one after the other and no stream is held for it
 * (lib/peek.ts): a browser gives one origin six connections over HTTP/1.1
 * (`r4 web`), and the open conversation, its commands and the list need
 * theirs in every tab. */
export const BACKGROUND_FOLLOW_LIMIT = 3;

/**
 * The conversations to look at without opening them, so that the list can
 * say which of them wait for the user (web-next-persona-10: the server's
 * list has no such mark): the newest `limit` listed as `ongoing`, without
 * `options.currentSid` (its stream is open already) and without `skip`
 * (archived here).
 */
export function followCandidates(
  summaries: readonly SessionSummary[],
  options: { currentSid?: string; skip?: ReadonlyMap<string, string>; limit?: number } = {},
): string[] {
  const wanted = summaries.filter(
    (summary) => summary.state === "ongoing" && summary.sid !== options.currentSid && options.skip?.has(summary.sid) !== true,
  );
  const newest = [...wanted].sort((a, b) => b.updatedAt - a.updatedAt || (a.sid > b.sid ? 1 : -1));
  return [...new Set(newest.map((summary) => summary.sid))].slice(0, options.limit ?? BACKGROUND_FOLLOW_LIMIT);
}

/** Rows of all groups in order, flattened. */
export function sidebarRows(groups: readonly SessionGroup[]): SessionRow[] {
  return groups.flatMap((group) => group.rows);
}
