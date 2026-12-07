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
 *   ` · no session matches "<filter>"` under a filter.
 * - With rows and an `input.status` of kind `stale` or `degraded`: that
 *   state row first, then the groups.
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
import { GROUP_ORDER, GROUP_TITLES, type GroupKey, type InboxRow, type InboxState, SESSION_VERB_HINTS } from "./types";

export const INBOX_MIN_WIDTH = 20;
/** The title column is at least this wide, and at most `TITLE_MAX_WIDTH`
 * or a third of the width, whichever is smaller. */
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
}

export const INBOX_EMPTY = "no sessions yet";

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
 * below `TITLE_MIN_WIDTH`, not above `min(TITLE_MAX_WIDTH, floor(width / 3))`.
 * When the two limits cross (a very narrow screen) the lower limit
 * `TITLE_MIN_WIDTH` wins. No rows: `TITLE_MIN_WIDTH`.
 */
export function inboxTitleWidth(rows: readonly InboxRow[], width: number): number {
  if (rows.length === 0) return TITLE_MIN_WIDTH;
  const widest = Math.max(...rows.map((row) => displayWidth(row.title)));
  const upper = Math.min(TITLE_MAX_WIDTH, Math.floor(width / 3));
  return Math.max(TITLE_MIN_WIDTH, Math.min(widest, upper));
}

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
  /** Rows on screen: Enter and Ctrl+R need one. Default: some. */
  rows?: number;
  /** The last read of the list failed: F5 asks again. */
  failed?: boolean;
}

/**
 * The keys the page footer names (`../keys-vocab.ts`), at most three:
 *
 * - a rename is open: `["enter rename", "esc cancel"]`;
 * - else `enter open` and `^R rename` (only with a row to act on), then
 *   what Esc does: `esc clear` while the filter has text, else `esc close`.
 *   After a read that failed `f5 retry` stands in the place of the rename.
 *
 * - the `.` verb menu is open: `SESSION_VERB_HINTS`.
 *
 * Ctrl+N (a new session) and Ctrl+E (the project) are not named (the
 * footer holds three keys). Ctrl+E still answers with a "not yet" toast;
 * Ctrl+N starts a new session since 2026-12-04 (gap C4).
 */
export function inboxFooterKeys(state: InboxState, context: InboxKeysContext = {}): string[] {
  if (state.rename !== null) return [KEY.rename, KEY.cancel];
  if (state.menu) return [...SESSION_VERB_HINTS];
  const open = (context.rows ?? 1) > 0 ? KEY.open : "";
  const second = context.failed ? KEY.retry : open === "" ? "" : KEY.renameSession;
  return footerKeys([open, second, escKey({ filter: state.filter })]);
}

/** The page: `height` rows (the rules are at the top of this file). */
export function inboxLines(input: InboxRenderInput): Row[] {
  if (input.height <= 0) return [];
  const width = Math.max(INBOX_MIN_WIDTH, input.width);
  const prompt = inboxPrompt(input.state, width);
  if (input.height === 1) return [prompt];
  const selected = input.rows.find((row) => row.id === input.state.selectedId) ?? input.rows[0];
  const body = buildBody(input, width, selected);
  return [...windowBody(body, input.height - 1), prompt];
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
  if (filter !== "") return stateRow({ kind: "empty", text: `no session matches "${filter}"` }, input, width);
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
  const titleWidth = inboxTitleWidth(input.rows, width);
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
