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

import { SESSION_GROUP_TITLES, sessionRows } from "../ui";
import type { SessionGroup, SessionListOptions, SessionRow, ViewState } from "../ui";
import type { SessionSummary } from "../types";

const GROUP_ORDER: readonly SessionGroup["id"][] = ["needs", "working", "recent"];

/** The row of a listed session the app does not follow. */
export function summaryRow(summary: SessionSummary, currentSid?: string): SessionRow {
  // Fields:
  //   sid: summary.sid; title: summary.title, or "new session" when it is ""
  //   after trim; project: ""; group: "working" when summary.state is
  //   "ongoing", else "recent"; running: 0; needsYou: 0; counts: "";
  //   no `question` key; lastAt: summary.updatedAt;
  //   current: summary.sid === currentSid.
  return {
    sid: summary.sid,
    title: summary.title.trim() === "" ? "new session" : summary.title,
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
 * 1. Followed rows: `sessionRows(view, { currentSid })` (console-ui). When
 *    such a row's `lastAt` is 0 and a summary has its sid, the row takes
 *    that summary's `updatedAt`.
 * 2. Listed rows: `summaryRow(s, currentSid)` for each summary whose sid is
 *    not followed and whose `state` is not `archived`. A sid listed twice
 *    gives one row (the first).
 * 3. Filter (`options.filter`): case-insensitive substring of title,
 *    project or question; "" or blanks keep every row.
 * 4. Inside a group: `lastAt` descending, then `sid` ascending.
 */
export function sidebarGroups(view: ViewState, summaries: readonly SessionSummary[], options: SessionListOptions = {}): SessionGroup[] {
  const followed = sessionRows(view, { currentSid: options.currentSid }).map((row) => withListedTime(row, summaries));
  const followedSids = new Set(followed.map((row) => row.sid));
  const listed = listedRows(summaries, followedSids, options.currentSid);
  const rows = [...followed, ...listed].filter((row) => matches(row, options.filter ?? ""));
  return GROUP_ORDER.flatMap((id) => {
    const group = rows.filter((row) => row.group === id).sort(byNewest);
    return group.length === 0 ? [] : [{ id, title: SESSION_GROUP_TITLES[id], rows: group }];
  });
}

/** Rows of all groups in order, flattened. */
export function sidebarRows(groups: readonly SessionGroup[]): SessionRow[] {
  return groups.flatMap((group) => group.rows);
}
