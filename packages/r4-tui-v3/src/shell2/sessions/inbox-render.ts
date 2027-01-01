/**
 * The Sessions inbox as rows of styled text (task s5-05): what the shell
 * draws in place of the Thread while the inbox is open. Pure; the same
 * input gives the same rows. Every row is a core `Row` of region
 * `"thread"`, built with the core's span helpers
 * (packages/r4-console-core/src/render/spans.ts).
 *
 * ```
 *  NEEDS YOU (1)
 *  ▌ ? fit residuals  reviewer › write results/fit.md?    1 running · 1 needs you · waiting 21s
 *  WORKING (1)
 *    ⠋ mouse          2 turns                                          1 running
 *  RECENT (2)
 *    ✓ old fit        5 turns                                             2h ago
 *    ✗ yield eval     failed · 1 turn                                     4d ago
 *  ⋯ blank rows up to height - 1 ⋯
 *  › type to filter
 * ```
 *
 * ## Layout (`inboxLines`)
 *
 * `width` below `INBOX_MIN_WIDTH` is drawn as `INBOX_MIN_WIDTH`. `height`
 * 0 or less gives []. Otherwise the result has exactly `height` rows: the
 * body in `height - 1` rows, then the prompt row (`inboxPrompt`).
 *
 * The body, before it is cut to its room:
 *
 * - With rows: for each group that has rows, in `GROUP_ORDER`, one title
 *   row (`groupTitle`) and then the group's rows in the order given
 *   (`inboxRowLine`).
 * - With no rows: the core's state row (`stateRowSpans`, glyph plus word):
 *   `input.status` when it is given and `state.filter` is "" (` ⠋ loading…`,
 *   ` ✗ failed: <why> · f5 retry`); else ` · no sessions yet`, or
 *   ` · no session matches "<filter>" · esc clears` under a filter.
 * - With rows and an `input.status` of kind `stale` or `degraded`: that
 *   state row first, then the groups.
 *
 * 2026-12-24 (audit compute IC-19, IC-20): `input.detail` is what is known
 * of the selected session (`entryFacts`); it stands in one row above the
 * prompt (while the `.` menu is open: the menu, one verb a row with its
 * letter, drawn as every other menu, 2026-12-25), more when it does not fit one (wrapped at its separators, never
 * cut; two rows hold every fact at 80 columns), and the body has that much
 * less room. With `input.more` the body
 * ends with a row that says how to ask for the rest of the list.
 *
 * The room is `height - 1` rows. A body that is shorter is padded below
 * with blank rows (`{ region: "thread", spans: [] }`). A body that is
 * longer is a window of `room` rows starting at
 * `clamp(selectedLine - floor(room / 2), 0, body.length - room)`, where
 * `selectedLine` is the body index of the selected row's line.
 *
 * The selected row is the row whose id is `state.selectedId`, else the
 * first row.
 */

import { type PaneState, fitTail, formatRelative, stateRowSpans } from "../../../../r4-console-core/src/render/index";
import { KEY, escKey, footerKeys } from "../keys-vocab";
import { menuRows } from "../menu/render";
import type { MenuItem } from "../menu/types";
import {
  MARK,
  SEP,
  displayWidth,
  formatLiveElapsed,
  justify,
  pad,
  span,
  spansWidth,
  stateGlyph,
  truncateSpans,
  type GlyphOptions,
  type Row,
  type Span,
} from "./render-kit";
import { wrapParts } from "./entry";
import { selectedRow } from "./inbox-keys";
import { GROUP_ORDER, GROUP_TITLES, type GroupKey, type InboxRow, type InboxState, SESSION_VERB_HINTS } from "./types";

export const INBOX_MIN_WIDTH = 20;
/** The title column is at least this wide. Up to `TITLE_MAX_WIDTH` (or a
 * third of the width) it is given whatever the rest of the row needs. */
export const TITLE_MIN_WIDTH = 8;
export const TITLE_MAX_WIDTH = 28;
/** The right-hand word of the session on screen. */
export const ON_SCREEN = "on screen";
export const FILTER_HINT = "type to filter";

export interface InboxRenderInput {
  rows: readonly InboxRow[];
  state: InboxState;
  width: number;
  height: number;
  /** The clock (epoch ms). */
  now: number;
  glyphs?: GlyphOptions;
  /** Minutes east of UTC: a session older than a week shows its local
   * date (the core's `formatRelative`). Default 0. */
  tzOffsetMin?: number;
  /** What the list's read is doing, when it is not simply done: `loading`
   * and `error` take the place of `no sessions yet`; `stale` stands above
   * the rows of an older read. */
  status?: PaneState;
  /** What is known of the selected session, part by part (IC-19); while
   * the `.` menu is open its rows (`p pin`, a letter and a word). */
  detail?: readonly string[];
  /** The menu row Enter runs (counted over the rows with a letter). */
  menuAt?: number;
  /** The list holds as many rows as it asked for: there may be more. */
  more?: boolean;
}

export const INBOX_EMPTY = "no sessions yet";
/** The detail of the selected row takes at most this many rows. */
export const DETAIL_ROWS_MAX = 3;
/** The body's last row while the list may hold more sessions (IC-20). */
export const MORE_HINT = "there may be more sessions: ↓ on the last row asks for them";

export interface RowLineOptions {
  selected: boolean;
  tzOffsetMin?: number;
  /** Columns of the row (already at least `INBOX_MIN_WIDTH`). */
  width: number;
  now: number;
  /** Columns of the title column (`inboxTitleWidth`). */
  titleWidth: number;
  glyphs?: GlyphOptions;
}

/**
 * The width of the title column: the widest title (`displayWidth`), not
 * below `TITLE_MIN_WIDTH`, not above the larger of
 * `min(TITLE_MAX_WIDTH, floor(width / 3))` and the columns the rows leave
 * free (2026-12-25: 28 columns cut a title in the middle of a word beside
 * 40 blank ones). A detail or a question counts up to a third of the width.
 * No rows: `TITLE_MIN_WIDTH`.
 */
export function inboxTitleWidth(rows: readonly InboxRow[], width: number, now = 0, tzOffsetMin = 0): number {
  if (rows.length === 0) return TITLE_MIN_WIDTH;
  const third = Math.floor(width / 3);
  const widest = Math.max(...rows.map((row) => displayWidth(row.title)));
  const rest = Math.max(...rows.map((row) => Math.min(third, displayWidth(row.question || row.detail)) + displayWidth(inboxRightText(row, now, tzOffsetMin))));
  const upper = Math.max(Math.min(TITLE_MAX_WIDTH, third), width - ROW_FIXED - rest);
  return Math.max(TITLE_MIN_WIDTH, Math.min(widest, upper));
}

/** Columns of a row that no text has: the lead and the glyph (5), the gap
 * after the title (2) and before the right side (2). */
const ROW_FIXED = 9;

/** What stands at the right end of a row, parts joined with the core's
 * `SEP`; a part that is "" is left out:
 *
 * 1. `row.counts`, in the groups `needsYou` and `working` only;
 * 2. `ON_SCREEN` when `row.current`;
 * 3. the time, when `row.at` is defined: group `needsYou` →
 *    `waiting <formatLiveElapsed(now - at)>`; group `recent` → the core's
 *    `formatRelative(at, now, tzOffsetMin)` (`2h ago`; a week or more ago
 *    the local date); group `working` → none.
 */
export function inboxRightText(row: InboxRow, now: number, tzOffsetMin = 0): string {
  const counts = row.group === "recent" ? "" : row.counts;
  const current = row.current ? ON_SCREEN : "";
  return [counts, current, inboxTimeText(row, now, tzOffsetMin)].filter((part) => part !== "").join(SEP);
}

/**
 * One session row, exactly `opts.width` columns wide when it has a right
 * side (the core's `justify(left, right, width)` pads between the two).
 *
 * Left side, in this order:
 *
 * 1. one blank;
 * 2. `MARK.focus` (style `bold`) when selected, else one blank;
 * 3. one blank;
 * 4. the state glyph: `stateGlyph(row.state, opts.glyphs)`, style
 *    `row.state`;
 * 5. one blank;
 * 6. the title, cut to `titleWidth` columns with `truncateSpans`; style
 *    `bold` when `row.current`, else no style;
 * 7. blanks up to the end of the title column, then two more
 *    (`pad(titleWidth - <title width> + 2)`);
 * 8. `row.question` with no style when it is not ""; else `row.detail`,
 *    style `dim` (left out when "").
 *
 * Right side: `inboxRightText(row, now)`, style `dim`; no right side when
 * it is "". The row is `justify(left, right, width)`: the right side is
 * never cut before the left.
 *
 * `region` is "thread"; `id` is `session:<row.id>`.
 */
export function inboxRowLine(row: InboxRow, opts: RowLineOptions): Row {
  const title = truncateSpans([span(row.title, row.current ? "bold" : undefined)], opts.titleWidth);
  const left: Span[] = [
    pad(1),
    opts.selected ? span(MARK.focus, "bold") : pad(1),
    pad(1),
    span(stateGlyph(row.state, opts.glyphs), row.state),
    pad(1),
    ...title,
    pad(opts.titleWidth - spansWidth(title) + 2),
  ];
  if (row.question !== "") left.push(span(row.question));
  else if (row.detail !== "") left.push(span(row.detail, "dim"));
  const rightText = inboxRightText(row, opts.now, opts.tzOffsetMin);
  const right = rightText === "" ? [] : [span(rightText, "dim")];
  return { region: "thread", id: `session:${row.id}`, spans: justify(left, right, opts.width) };
}

/** ` NEEDS YOU (2)`: one blank, `GROUP_TITLES[key]`, the count in
 * brackets; one span of style `bold`; region "thread". */
export function groupTitle(key: GroupKey, count: number): Row {
  return { region: "thread", spans: [span(` ${GROUP_TITLES[key]} (${count})`, "bold")] };
}

/**
 * The last row of the page, cut to `width` with `truncateSpans`:
 *
 * - a rename is open: ` rename › ` (style `bold`; the mark is
 *   `MARK.user`) then the name being typed, no style;
 * - else with a filter: ` › ` (style `bold`) then the filter, no style;
 * - else: ` › ` (style `bold`) then `FILTER_HINT`, style `dim`.
 *
 * A name or a filter wider than the row shows its end behind `…`
 * (`fitTail`): that is where the typing happens.
 */
export function inboxPrompt(state: InboxState, width: number): Row {
  const lead = state.rename !== null ? ` rename ${MARK.user} ` : ` ${MARK.user} `;
  const typed = state.rename ?? state.filter;
  const body = typed === "" && state.rename === null ? span(FILTER_HINT, "dim") : span(fitTail(typed, width - displayWidth(lead)));
  return { region: "thread", spans: truncateSpans([span(lead, "bold"), body], width) };
}

export interface InboxKeysContext {
  /** The `.` menu's hints for the selected row (`./verbs.ts` `verbHints`);
   * absent: `SESSION_VERB_HINTS`. */
  verbs?: readonly string[];
  /** Rows on screen: Enter and Ctrl+R need one. Default: some. */
  rows?: number;
  /** The last read of the list failed: F5 asks again. */
  failed?: boolean;
}

/**
 * The keys the page footer names (`../keys-vocab.ts`), at most three:
 *
 * - a rename is open: `["enter rename", "esc cancel"]`;
 * - else `enter open` and `. actions` (only with a row to act on), then
 *   what Esc does: `esc clear` while the filter has text, else `esc close`.
 *   After a read that failed `f5 retry` stands in the place of the actions.
 *
 * - the `.` verb menu is open: `SESSION_VERB_HINTS`; while it asks before
 *   a verb: `["enter run", "esc close"]`, as every other question.
 *
 * Ctrl+N (a new session) and Ctrl+E (the project list, since 2026-12-24)
 * are not named: the footer holds three keys; the help page names them.
 */
export function inboxFooterKeys(state: InboxState, context: InboxKeysContext = {}): string[] {
  if (state.rename !== null) return [KEY.rename, KEY.cancel];
  if (state.menu) return menuKeys(state, context);
  const open = (context.rows ?? 1) > 0 ? KEY.open : "";
  const second = context.failed ? KEY.retry : open === "" ? "" : KEY.actions;
  return footerKeys([open, second, escKey({ filter: state.filter })]);
}

function menuKeys(state: InboxState, context: InboxKeysContext): string[] {
  return state.confirm === undefined ? [...(context.verbs ?? SESSION_VERB_HINTS)] : [KEY.run, KEY.close];
}

/** The page: `height` rows (the rules are at the top of this file). */
export function inboxLines(input: InboxRenderInput): Row[] {
  if (input.height <= 0) return [];
  const width = Math.max(INBOX_MIN_WIDTH, input.width);
  const prompt = inboxPrompt(input.state, width);
  if (input.height === 1) return [prompt];
  const selected = selectedRow(input.state, input.rows);
  const body = buildBody(input, width, selected);
  const detail = detailRows(input, width, input.height - 2);
  return [...windowBody(body, input.height - 1 - detail.length), ...detail, prompt];
}

/** The selected session's facts, dim, under the list: as many rows as they
 * need, at most `DETAIL_ROWS_MAX` and never the list's last row of room. */
function detailRows(input: InboxRenderInput, width: number, room: number): Row[] {
  if (input.rows.length === 0 || !input.detail || input.detail.length === 0) return [];
  if (input.state.menu) return menuDetail(input, input.detail, width, room);
  const lines = wrapParts(input.detail, width - 2).slice(0, Math.max(0, Math.min(DETAIL_ROWS_MAX, room)));
  return lines.map((line): Row => ({ region: "thread", spans: truncateSpans([pad(1), span(line, "dim")], width) }));
}

/** `p pin` as the menu item it is; undefined for a row that only says
 * something (`no verb for this session`, a question). */
function menuItemOf(hint: string): MenuItem | undefined {
  const found = /^([a-z]) (.+)$/u.exec(hint);
  return found === null ? undefined : { id: found[1] as string, key: found[1] as string, label: found[2] as string };
}

/** The rows of the `.` menu that can be chosen. */
export function menuItemsOf(hints: readonly string[]): MenuItem[] {
  return hints.flatMap((hint) => menuItemOf(hint) ?? []);
}

/** The `.` menu of the selected row, one hint a row, as `../menu/render.ts`
 * draws every menu. The rows without a letter stand under the title. */
function menuDetail(input: InboxRenderInput, hints: readonly string[], width: number, room: number): Row[] {
  const items = menuItemsOf(hints);
  const said = hints.filter((hint) => menuItemOf(hint) === undefined);
  const title = input.rows.find((row) => row.id === input.state.selectedId)?.title ?? "";
  const rows = menuRows({ title, items, selected: Math.min(input.menuAt ?? 0, items.length - 1) }, width, { ascii: input.glyphs?.ascii });
  const notes = said.map((text): Row => ({ region: "thread", spans: truncateSpans([pad(3), span(text)], width) }));
  const all = [rows[0] as Row, ...notes, ...rows.slice(1)].map((row): Row => ({ ...row, region: "thread" }));
  return all.slice(0, Math.max(0, room));
}

interface InboxBody {
  lines: Row[];
  selectedLine: number;
}

function inboxTimeText(row: InboxRow, now: number, tzOffsetMin: number): string {
  if (row.at === undefined || row.group === "working") return "";
  return row.group === "needsYou" ? `waiting ${formatLiveElapsed(now - row.at)}` : formatRelative(row.at, now, tzOffsetMin);
}

function stateRow(state: PaneState, input: InboxRenderInput, width: number): Row {
  return { region: "thread", spans: stateRowSpans(state, { ...input.glyphs, width }) };
}

function emptyBodyRow(input: InboxRenderInput, width: number): Row {
  const filter = input.state.filter;
  if (filter !== "") return stateRow({ kind: "empty", text: `no session matches "${filter}"${SEP}esc clears` }, input, width);
  return stateRow(input.status ?? { kind: "empty", text: INBOX_EMPTY }, input, width);
}

/** The state row above rows that are not the whole truth; [] otherwise. */
function noticeRows(input: InboxRenderInput, width: number): Row[] {
  const status = input.status;
  if (status === undefined || (status.kind !== "stale" && status.kind !== "degraded")) return [];
  return [stateRow(status, input, width)];
}

function buildBody(input: InboxRenderInput, width: number, selected: InboxRow | undefined): InboxBody {
  if (input.rows.length === 0) return { lines: [emptyBodyRow(input, width)], selectedLine: 0 };
  const titleWidth = inboxTitleWidth(input.rows, width, input.now, input.tzOffsetMin);
  const lines: Row[] = noticeRows(input, width);
  let selectedLine = 0;
  for (const key of GROUP_ORDER) {
    const rows = input.rows.filter((row) => row.group === key);
    if (rows.length === 0) continue;
    lines.push(groupTitle(key, rows.length));
    for (const row of rows) {
      if (row === selected) selectedLine = lines.length;
      lines.push(
        inboxRowLine(row, {
          selected: row === selected,
          width,
          now: input.now,
          titleWidth,
          glyphs: input.glyphs,
          tzOffsetMin: input.tzOffsetMin,
        }),
      );
    }
  }
  if (input.more) lines.push({ region: "thread", spans: truncateSpans([pad(3), span(MORE_HINT, "dim")], width) });
  return { lines, selectedLine };
}

function windowBody(body: InboxBody, room: number): Row[] {
  if (body.lines.length <= room) {
    const blanks = Array.from({ length: room - body.lines.length }, (): Row => ({ region: "thread", spans: [] }));
    return [...body.lines, ...blanks];
  }
  const start = Math.min(body.lines.length - room, Math.max(0, body.selectedLine - Math.floor(room / 2)));
  return body.lines.slice(start, start + room);
}
