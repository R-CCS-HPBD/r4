/**
 * The Sessions inbox as rows (task s5-03): the listed sessions and the
 * open ones, merged, grouped Needs you / Working / Recent, filtered and
 * ordered (plan section 2.2, "Sessions"). Pure.
 *
 * ## Which sessions
 *
 * 1. Every `live` session whose id is not "". When an entry has the same
 *    id, the two are one row.
 * 2. Every entry that is not live and not archived. (An archived entry
 *    that is live is shown: it is open.)
 *
 * ## One row
 *
 * A live session L, with its entry E when there is one:
 *
 * | Field | Value |
 * |---|---|
 * | `title` | `L.title`; when that is "": `E.title`; with no E: `NEW_TITLE` |
 * | `project` | `L.project`; when that is "": `E.project`; with no E: "" |
 * | `group` | `needsYou` when `L.needsYou > 0`; else `working` when `L.running > 0`; else `recent` |
 * | `state` | `needsYou` → "needsYou"; `working` → "running"; `recent` → `entryStateKey(E)`, "waiting" with no E |
 * | `counts` | the core's `attentionLabel({ running, needsYou }, "")` |
 * | `question` | group `needsYou`: `questionLine(L)`; else "" |
 * | `detail` | `entryDetail(E)`; "" with no E |
 * | `at` | group `needsYou`: `L.askAt`; else `E.updatedAt` (undefined with no E) |
 * | `open` | true |
 *
 * An entry E that is not live:
 *
 * | Field | Value |
 * |---|---|
 * | `title`, `project` | E's |
 * | `group` | `working` when `isRemoteRunning(E)`; else `recent` |
 * | `state` | `working` → "running"; `recent` → `entryStateKey(E)` |
 * | `counts`, `question` | "" |
 * | `detail` | `working`: `running on <E.venue>`; `recent`: `entryDetail(E)` |
 * | `at` | `E.updatedAt` |
 * | `open` | false |
 *
 * `current` is true for the row whose id is `currentId` (never when
 * `currentId` is "").
 *
 * ## Filter
 *
 * The filter is split at white space into terms. A row stays when every
 * term is found, ignoring case, in `title + " " + project + " " + question`.
 * A blank filter keeps every row.
 *
 * Three kinds of term are not text (2026-12-04, gap C9, the classic
 * Sessions pane's `s`, `v` and `A` filters): `state:<word>` keeps the
 * entries whose state starts with the word, `venue:<word>` those whose
 * venue starts with it, and `archived` lists the archived entries instead
 * of the others (no open session is archived).
 *
 * 2026-12-24 (audit compute IC-20, IC-26): `queryOf` gives the words the
 * server filters by itself (`archived`, an exact `state:` word, `venue:local`
 * or `venue:frontend`), which the feed asks for; a word still being typed
 * filters the rows on screen as before. `children` lists the sub-agent
 * sessions instead of the conversations.
 *
 * A pinned entry says `pinned` first in its detail (IC-19).
 *
 * ## Order
 *
 * Groups in `GROUP_ORDER`. Inside a group the sort is stable:
 *
 * - `needsYou`: `at` ascending (the oldest question first); a row without
 *   `at` last.
 * - `working`: open rows first, in the order of `live`; then the others,
 *   `at` descending, a row without `at` last.
 * - `recent`: open rows first, in the order of `live`; then pinned
 *   entries; then the rest. Inside "pinned" and inside "the rest": `at`
 *   descending, a row without `at` last, ties in the order of `entries`.
 */

import { MARK } from "./render-kit";
import { attentionLabel } from "../../../../r4-console-core/src/tasks/index";
import { entryDetail, entryStateKey, isRemoteRunning, oneLine } from "./entry";
import { SEP } from "./render-kit";
import { type GroupKey, type InboxInput, type InboxRow, type ListQuery, type LiveSession, type SessionEntry, GROUP_ORDER, GROUP_TITLES } from "./types";

/** The title of an open session that has none and is not listed. */
export const NEW_TITLE = "new session";

/** `reviewer › write results/fit.md?`: who asks, the core's crumb mark
 * (`MARK.crumb`) between blanks, then the question. Only the question when
 * `askFrom` is ""; "" when `question` is "". */
export function questionLine(live: Pick<LiveSession, "question" | "askFrom">): string {
  if (live.question === "") return "";
  return live.askFrom === "" ? live.question : `${live.askFrom} ${MARK.crumb} ${live.question}`;
}

interface RankedRow {
  row: InboxRow;
  /** Open rows, then pinned/working rows, then the remaining recent rows. */
  rank: number;
}

function isCurrent(id: string, currentId: string): boolean {
  return currentId !== "" && id === currentId;
}

function liveGroup(live: LiveSession): GroupKey {
  if (live.needsYou > 0) return "needsYou";
  if (live.running > 0) return "working";
  return "recent";
}

function liveTitle(live: LiveSession, entry: SessionEntry | undefined): string {
  return oneLine(live.title) || entry?.title || NEW_TITLE;
}

function liveProject(live: LiveSession, entry: SessionEntry | undefined): string {
  return live.project || entry?.project || "";
}

function liveState(group: GroupKey, entry: SessionEntry | undefined): InboxRow["state"] {
  if (group === "needsYou") return "needsYou";
  if (group === "working") return "running";
  return entry ? entryStateKey(entry) : "waiting";
}

function liveRow(live: LiveSession, entry: SessionEntry | undefined, currentId: string): InboxRow {
  const group = liveGroup(live);
  return {
    id: live.id,
    title: liveTitle(live, entry),
    project: liveProject(live, entry),
    group,
    state: liveState(group, entry),
    open: true,
    current: isCurrent(live.id, currentId),
    counts: attentionLabel({ running: live.running, needsYou: live.needsYou }, ""),
    question: group === "needsYou" ? questionLine(live) : "",
    detail: entry ? listedDetail(entry) : "",
    at: group === "needsYou" ? live.askAt : entry?.updatedAt,
  };
}

const joined = (parts: readonly string[]): string => parts.filter((part) => part !== "").join(SEP);

/** `pinned · 5 turns`: what a listed entry says of itself. */
function listedDetail(entry: SessionEntry): string {
  return joined([entry.pinned ? "pinned" : "", entryDetail(entry)]);
}

/** `sub-agent of 1a2b3c4d · planner · completed`. */
function childDetail(entry: SessionEntry): string {
  const parent = entry.parent ? `sub-agent of ${oneLine(entry.parent).slice(0, 8)}` : "sub-agent";
  return joined([parent, oneLine(entry.agent ?? ""), entry.state]);
}

function restingDetail(entry: SessionEntry): string {
  return entry.child ? childDetail(entry) : listedDetail(entry);
}

function entryRow(entry: SessionEntry, currentId: string): InboxRow {
  const working = !entry.child && isRemoteRunning(entry);
  return {
    ...(entry.child ? { child: true as const } : {}),
    id: entry.id,
    title: entry.title,
    project: entry.project,
    group: working ? "working" : "recent",
    state: working ? "running" : entryStateKey(entry),
    open: false,
    current: isCurrent(entry.id, currentId),
    counts: "",
    question: "",
    detail: working ? `running on ${oneLine(entry.venue)}` : restingDetail(entry),
    at: entry.updatedAt,
  };
}

function entryRank(entry: SessionEntry): number {
  if (isRemoteRunning(entry)) return 1;
  return entry.pinned ? 1 : 2;
}

function filterTerms(filter: string | undefined): string[] {
  return (filter ?? "")
    .trim()
    .split(/\s+/u)
    .filter((term) => term !== "")
    .map((term) => term.toLowerCase());
}

interface FilterSpec {
  text: string[];
  state: string[];
  venue: string[];
  archived: boolean;
  children: boolean;
}

/** The filter words that are not text. */
const WORDS: ReadonlySet<string> = new Set(["archived", "children"]);
/** The states and venues the server filters by (`lib/session-filters.ts`). */
const SERVER_STATES: ReadonlySet<string> = new Set(["ongoing", "stopped", "completed", "error"]);
const SERVER_VENUES: ReadonlySet<string> = new Set(["local", "frontend"]);

function prefixed(terms: readonly string[], prefix: string): string[] {
  return terms.filter((term) => term.startsWith(prefix) && term.length > prefix.length).map((term) => term.slice(prefix.length));
}

function filterSpec(filter: string | undefined): FilterSpec {
  const terms = filterTerms(filter);
  const text = terms.filter((term) => !WORDS.has(term) && !term.startsWith("state:") && !term.startsWith("venue:"));
  return { text, state: prefixed(terms, "state:"), venue: prefixed(terms, "venue:"), archived: terms.includes("archived"), children: terms.includes("children") };
}

/** The one word of `words` the server knows; undefined for none, or for
 * two (the server takes one value: the rows on screen are filtered). */
function serverWord(words: readonly string[], known: ReadonlySet<string>): string | undefined {
  return words.length === 1 && known.has(words[0] as string) ? words[0] : undefined;
}

/** What the list must ask the server for under this filter (IC-20). */
export function queryOf(filter: string | undefined): ListQuery {
  const spec = filterSpec(filter);
  const state = serverWord(spec.state, SERVER_STATES);
  const venue = serverWord(spec.venue, SERVER_VENUES);
  return {
    ...(state ? { state } : {}),
    ...(venue ? { venue } : {}),
    ...(spec.archived ? { archived: true as const } : {}),
    ...(spec.children ? { children: true as const } : {}),
  };
}

function fieldMatches(value: string, wanted: readonly string[]): boolean {
  return wanted.length === 0 || wanted.some((word) => value.toLowerCase().startsWith(word));
}

function rowMatches(row: InboxRow, entry: SessionEntry | undefined, spec: FilterSpec): boolean {
  const text = `${row.title} ${row.project} ${row.question}`.toLowerCase();
  if (!spec.text.every((term) => text.includes(term))) return false;
  return fieldMatches(entry?.state ?? "", spec.state) && fieldMatches(entry?.venue ?? "", spec.venue);
}

/** The entry belongs to the list this filter shows: the children or the
 * conversations, the archived or the others (a child is never archived). */
function listedUnder(entry: SessionEntry, spec: FilterSpec): boolean {
  if (Boolean(entry.child) !== spec.children) return false;
  return spec.children || entry.archived === spec.archived;
}

/** Compare times without subtraction: equal infinities and NaN stay ties. */
function compareTime(a: number | undefined, b: number | undefined, newestFirst: boolean): number {
  if (a === undefined) return b === undefined ? 0 : 1;
  if (b === undefined) return -1;
  if (a < b) return newestFirst ? 1 : -1;
  if (a > b) return newestFirst ? -1 : 1;
  return 0;
}

function compareRanked(a: RankedRow, b: RankedRow): number {
  if (a.rank === 0 && b.rank === 0) return 0;
  return a.rank - b.rank || compareTime(a.row.at, b.row.at, true);
}

function sortGroup(rows: readonly RankedRow[], group: GroupKey): RankedRow[] {
  const copy = [...rows];
  if (group === "needsYou") return copy.sort((a, b) => compareTime(a.row.at, b.row.at, false));
  return copy.sort(compareRanked);
}

/** The rows of the inbox in display order (the rules are at the top of
 * this file). */
export function inboxRows(input: InboxInput): InboxRow[] {
  const entriesById = new Map(input.entries.map((entry) => [entry.id, entry] as const));
  const spec = filterSpec(input.filter);
  const liveIds = new Set<string>();
  const ranked: RankedRow[] = [];
  for (const live of input.live) {
    if (live.id === "") continue;
    liveIds.add(live.id);
    if (!spec.archived && !spec.children) ranked.push({ row: liveRow(live, entriesById.get(live.id), input.currentId), rank: 0 });
  }
  for (const entry of input.entries) {
    if (liveIds.has(entry.id) || !listedUnder(entry, spec)) continue;
    ranked.push({ row: entryRow(entry, input.currentId), rank: entryRank(entry) });
  }
  const matching = ranked.filter((item) => rowMatches(item.row, entriesById.get(item.row.id), spec));
  return GROUP_ORDER.flatMap((group) =>
    sortGroup(
      matching.filter((item) => item.row.group === group),
      group,
    ).map((item) => item.row),
  );
}

export interface InboxSection {
  key: GroupKey;
  /** `GROUP_TITLES[key]`. */
  title: string;
  rows: InboxRow[];
}

/** The rows by group, in `GROUP_ORDER`; a group with no row is left out.
 * The order of the rows inside a group is kept. */
export function inboxSections(rows: readonly InboxRow[]): InboxSection[] {
  const sections: InboxSection[] = [];
  for (const key of GROUP_ORDER) {
    const grouped = rows.filter((row) => row.group === key);
    if (grouped.length > 0) sections.push({ key, title: GROUP_TITLES[key], rows: grouped });
  }
  return sections;
}
