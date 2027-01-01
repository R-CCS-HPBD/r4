/**
 * The generic picker as rows of styled text (task ux-s6a-02): what the
 * shell draws in place of the Thread while a picker page is open. Pure;
 * the same input gives the same rows. Every row is a core `Row` of region
 * `"thread"`, built with the core's span helpers
 * (packages/r4-console-core/src/render/spans.ts), re-exported by
 * `../sessions/render-kit.ts`.
 *
 * ```
 *  WORKFLOWS (2)
 *  ▌ ✓ fit-residuals   fit a line to the picks · v1.2.0          private
 *    ✓ video-ai        detect and track                            shared
 *  SKILLS (1)
 *    ✓ code            run and edit code                           active
 *  ⋯ blank rows up to height - 1 ⋯
 *  › type to filter
 * ```
 *
 * ## Layout (`pickerLines`)
 *
 * `width` below `PICKER_MIN_WIDTH` is drawn as `PICKER_MIN_WIDTH`. `height`
 * 0 or less gives []. `height` 1 gives only the prompt row. Otherwise the
 * result has exactly `height` rows: the body in `height - 1` rows, then the
 * prompt row (`pickerPrompt`).
 *
 * The body, before it is cut to its room:
 *
 * - With rows: the groups in the order of `input.groups` (only those that
 *   have rows), then every other group key of the rows in the order it is
 *   first seen. For each: one title row (`pickerGroupTitle(title, count)`,
 *   where `title` is the `PickerGroup.title` of that key, or the key itself
 *   when `input.groups` has none, and `count` the number of rows of that
 *   group), then the group's rows in the order given (`pickerRowLine`).
 * - With no rows: the core's state row (`stateRowSpans`, glyph plus word):
 *   `input.status` when it is given and `filter` is "" (` ⠋ loading…`,
 *   ` ✗ failed: <why> · f5 retry`); else the empty state: ` · <input.empty>`
 *   when `filter` is "", else ` · nothing matches "<filter>" · esc clears`.
 * - With rows and an `input.status` of kind `stale` or `degraded`: that
 *   state row first (the rows under it are not the whole truth), then the
 *   groups.
 *
 * The room is `height - 1` rows. A shorter body is padded below with blank
 * rows (`{ region: "thread", spans: [] }`). A longer body is a window of
 * `room` rows starting at
 * `min(body.length - room, max(0, selectedLine - floor(room / 2)))`, where
 * `selectedLine` is the body index of the selected row's line (title rows
 * count).
 *
 * The selected row is `picker.ts` `selectedItem`: the row whose id is
 * `input.selectedId`, else the first row that is not a `lead` row.
 *
 * ## Untrusted text
 *
 * Every text of an item (`title`, `detail`, `right`) and the filter are
 * drawn as `safeText(text)` (the core's, one line): an ESC in a workflow's
 * description must not reach the terminal.
 */

import { type PaneState, fitTail, safeText, stateRowSpans, wrapSpans } from "../../../../r4-console-core/src/render/index";
import {
  MARK,
  SEP,
  displayWidth,
  justify,
  pad,
  span,
  spansWidth,
  stateGlyph,
  truncateSpans,
  type GlyphOptions,
  type Row,
  type Span,
} from "../sessions/render-kit";
import { selectedItem } from "./picker";
import type { PickerGroup, PickerItem } from "./types";

export const PICKER_MIN_WIDTH = 20;
/** The title column is at least this wide, and at most `PICKER_TITLE_MAX`
 * or a third of the width, whichever is smaller. */
export const PICKER_TITLE_MIN = 8;
export const PICKER_TITLE_MAX = 32;
export const PICKER_FILTER_HINT = "type to filter";

export interface PickerRenderInput {
  /** The rows shown (already filtered, `pickerRows`), in order. */
  rows: readonly PickerItem[];
  groups: readonly PickerGroup[];
  /** The selected row's id; "" (or an id not in `rows`): the first row. */
  selectedId: string;
  filter: string;
  /** The words of an empty page with no filter (e.g. `no workflows yet`). */
  empty: string;
  /** What the page's read is doing, when it is not simply done: `loading`
   * and `error` take the place of the empty words; `stale` and `degraded`
   * stand above the rows. */
  status?: PaneState;
  width: number;
  height: number;
  glyphs?: GlyphOptions;
  /** Dim words at the right of the prompt row while the filter is empty
   * (Compute's counts, 2026-12-24), the most important first: the parts
   * that do not fit beside the hint are left out, the last ones first. */
  summary?: readonly string[];
}

export interface PickerRowOptions {
  selected: boolean;
  /** Columns of the row (already at least `PICKER_MIN_WIDTH`). */
  width: number;
  /** Columns of the title column (`pickerTitleWidth`). */
  titleWidth: number;
  glyphs?: GlyphOptions;
}

/**
 * The width of the title column: the widest `safeText(title)`
 * (`displayWidth`), not below `PICKER_TITLE_MIN`, not above
 * `min(PICKER_TITLE_MAX, floor(width / 3))`. When the two limits cross
 * (a narrow screen) `PICKER_TITLE_MIN` wins. No rows: `PICKER_TITLE_MIN`.
 */
export function pickerTitleWidth(rows: readonly PickerItem[], width: number): number {
  if (rows.length === 0) return PICKER_TITLE_MIN;
  const widest = Math.max(...rows.map((row) => displayWidth(safeText(row.title))));
  const upper = Math.min(PICKER_TITLE_MAX, Math.floor(width / 3));
  return Math.max(PICKER_TITLE_MIN, Math.min(widest, upper));
}

/**
 * One item row. Left side, in this order:
 *
 * 1. one blank;
 * 2. `MARK.focus` (style `bold`) when selected, else one blank;
 * 3. one blank;
 * 4. only when `item.state` is defined: the glyph
 *    `stateGlyph(item.state, opts.glyphs)` with style `item.state`, then
 *    one blank;
 * 5. the title (`safeText`), cut to `titleWidth` with `truncateSpans`;
 *    style `bold` when selected, else no style;
 * 6. `pad(titleWidth - <cut title width> + 2)`;
 * 7. the detail (`safeText`), style `dim`, left out when "".
 *
 * Right side: the right text (`safeText`), style `dim`; `[]` when "".
 * The row is `justify(left, right, opts.width)`. `region` is "thread";
 * `id` is `item.id`.
 */
export function pickerRowLine(item: PickerItem, opts: PickerRowOptions): Row {
  const left = rowHead(item, opts);
  const detail = safeText(item.detail);
  if (detail !== "") left.push(span(detail, "dim"));
  const rightText = safeText(item.right);
  const right = rightText === "" ? [] : [span(rightText, "dim")];
  return { region: "thread", id: item.id, spans: justify(left, right, opts.width) };
}

/** The first row of a wrapped detail keeps at least this many columns
 * beside the right text; with fewer the right text joins the words. */
const WRAP_FIRST_MIN = 20;

/** The rows of an item: one, or with `item.wrap` the detail's words
 * continued under themselves, so a sentence is read whole (2026-12-25).
 * Only the first row leaves room for the right text. */
export function pickerRowLines(item: PickerItem, opts: PickerRowOptions): Row[] {
  const column = spansWidth(rowHead(item, opts));
  const room = opts.width - column - 1;
  if (item.wrap !== true) return needsTwoRows(item, opts, column) ? twoRows(item, opts) : [pickerRowLine(item, opts)];
  if (room < 10) return [pickerRowLine(item, opts)];
  const right = safeText(item.right);
  const beside = room - (right === "" ? 0 : displayWidth(right) + 1);
  if (displayWidth(safeText(item.detail)) <= beside) return [pickerRowLine(item, opts)];
  if (beside < WRAP_FIRST_MIN) return wrappedRows({ ...item, detail: `${item.detail}${right === "" ? "" : `${SEP}${right}`}`, right: "" }, opts, column, room, room);
  return wrappedRows(item, opts, column, beside, room);
}

/** A detail that is cut keeps the row on one line while it has this many
 * columns; with fewer it goes under the title. */
export const DETAIL_MIN = 24;

/** The columns before the title: the focus mark and the state glyph. */
function leadWidth(item: PickerItem): number {
  return item.state === undefined ? 3 : 5;
}

function rightWidth(item: PickerItem): number {
  const right = safeText(item.right);
  return right === "" ? 0 : displayWidth(right) + 1;
}

/** The row does not say enough on one line (UX review 2026-12-30,
 * rubric-06: forty-nine job rows read `fx-alpha-stan…  completed_fi…`): its
 * title is cut by the title column, or its detail is cut to less than
 * `DETAIL_MIN` columns. */
function needsTwoRows(item: PickerItem, opts: PickerRowOptions, column: number): boolean {
  if (displayWidth(safeText(item.title)) > opts.titleWidth) return true;
  const room = opts.width - column - rightWidth(item);
  const detail = displayWidth(safeText(item.detail));
  return detail > room && room < DETAIL_MIN;
}

/** The title and the right text on the first row, the title as wide as the
 * row lets it be; the detail on a dim row under the title. */
function twoRows(item: PickerItem, opts: PickerRowOptions): Row[] {
  const lead = leadWidth(item);
  // The title, the two blanks after it, the right text and its blank.
  const titleWidth = Math.max(1, opts.width - lead - 2 - rightWidth(item));
  const first = pickerRowLine({ ...item, detail: "" }, { ...opts, titleWidth });
  const detail = safeText(item.detail);
  if (detail === "") return [first];
  return [first, { region: "thread", id: item.id, spans: truncateSpans([pad(lead), span(detail, "dim")], opts.width) }];
}

function wrappedRows(item: PickerItem, opts: PickerRowOptions, column: number, first: number, room: number): Row[] {
  const detail = safeText(item.detail);
  const start = wrapText(detail, first)[0] ?? "";
  const rest = detail.slice(start.trimEnd().length).trimStart();
  const more = rest === "" ? [] : wrapText(rest, room);
  return [pickerRowLine({ ...item, detail: start.trimEnd() }, opts), ...more.map((words): Row => ({ region: "thread", id: item.id, spans: [pad(column), span(words, "dim")] }))];
}

function wrapText(words: string, width: number): string[] {
  return wrapSpans([span(words)], width).map((spans) => spans.map((one) => one.text).join(""));
}

/** Everything left of the detail (1 to 6 above). */
function rowHead(item: PickerItem, opts: PickerRowOptions): Span[] {
  const title = truncateSpans([span(safeText(item.title), opts.selected ? "bold" : undefined)], opts.titleWidth);
  const left: Span[] = [pad(1), opts.selected ? span(MARK.focus, "bold") : pad(1), pad(1)];
  if (item.state !== undefined) left.push(span(stateGlyph(item.state, opts.glyphs), item.state), pad(1));
  left.push(...title, pad(opts.titleWidth - spansWidth(title) + 2));
  return left;
}

/** ` WORKFLOWS (2)`: one blank, `title` in upper case, the count in
 * brackets (none for a group of `lead` rows); one span of style `bold`;
 * region "thread". */
export function pickerGroupTitle(title: string, count?: number): Row {
  const counted = count === undefined ? "" : ` (${count})`;
  return { region: "thread", spans: [span(` ${safeText(title).toUpperCase()}${counted}`, "bold")] };
}

/** The count of a group's heading: its things, `extra` and `lead` rows left
 * out; undefined when it has only lines about the page. */
function groupCount(rows: readonly PickerItem[]): number | undefined {
  if (rows.every((row) => row.lead === true)) return undefined;
  return rows.filter((row) => row.extra !== true && row.lead !== true).length;
}

/**
 * The last row of the page, cut to `width` with `truncateSpans`:
 * with a filter: ` › ` (style `bold`, the mark is `MARK.user`) then
 * `safeText(filter)`, no style, as its end when it is wider than the room
 * (`fitTail`: the typing happens there); else ` › ` (style `bold`) then
 * `PICKER_FILTER_HINT`, style `dim`. Region "thread".
 */
export function pickerPrompt(filter: string, width: number, summary: readonly string[] = []): Row {
  if (filter !== "") return { region: "thread", spans: truncateSpans([span(` ${MARK.user} `, "bold"), span(fitTail(safeText(filter), width - 3))], width) };
  const hint: Span[] = [span(` ${MARK.user} `, "bold"), span(PICKER_FILTER_HINT, "dim")];
  const words = summaryThatFits(summary, width - spansWidth(hint) - 2);
  return { region: "thread", spans: words === "" ? truncateSpans(hint, width) : justify(hint, [span(words, "dim")], width) };
}

/** The leading parts of the summary that fit `room` columns, joined; the
 * hint keeps its place and the last parts yield first. */
function summaryThatFits(parts: readonly string[], room: number): string {
  let words = "";
  for (const part of parts.map((one) => safeText(one)).filter((one) => one !== "")) {
    const next = words === "" ? part : `${words}${SEP}${part}`;
    if (displayWidth(next) > room) break;
    words = next;
  }
  return words;
}

/** The core's `fitTail` (a field being typed in shows where the typing
 * is); it lived here until 2026-12-04. */
export { fitTail };

/** The page: `height` rows (the rules are at the top of this file). */
export function pickerLines(input: PickerRenderInput): Row[] {
  if (input.height <= 0) return [];
  const width = Math.max(PICKER_MIN_WIDTH, input.width);
  const prompt = pickerPrompt(input.filter, width, input.summary);
  if (input.height === 1) return [prompt];
  const selected = selectedItem(input, input.rows);
  const body = buildBody(input, width, selected);
  return [...windowBody(body, input.height - 1), prompt];
}

interface PickerBody {
  lines: Row[];
  selectedLine: number;
}

/** Rows after the first of a wrapped state row start this far in. */
const STATE_HANG = 3;

/** The state row, its reason whole: a row wider than the page wraps at its
 * words (UX review 2026-12-30, rubric-06: `⊘ degraded: 4 of 6 sources
 * did…` said which sources nowhere). */
function stateRows(state: PaneState, input: PickerRenderInput, width: number): Row[] {
  const whole = stateRowSpans(state, { ...input.glyphs, width: Number.MAX_SAFE_INTEGER });
  if (spansWidth(whole) <= width) return [{ region: "thread", spans: whole }];
  const rows = wrapSpans(whole, Math.max(1, width - STATE_HANG));
  return rows.map((spans, index): Row => ({ region: "thread", spans: index === 0 ? spans : [pad(STATE_HANG), ...spans] }));
}

/** After `nothing matches "j"`: the way back to the whole list (UX review
 * 2026-12-30, persona-23: a letter typed to move emptied the page and
 * nothing said the letter was a filter). */
export const FILTER_CLEARS = "esc clears";

function emptyBodyRows(input: PickerRenderInput, width: number): Row[] {
  if (input.filter !== "") return stateRows({ kind: "empty", text: `nothing matches "${input.filter}"${SEP}${FILTER_CLEARS}` }, input, width);
  return stateRows(input.status ?? { kind: "empty", text: input.empty }, input, width);
}

/** The state row above rows that are not the whole truth; [] otherwise. */
function noticeRows(input: PickerRenderInput, width: number): Row[] {
  const status = input.status;
  if (status === undefined || (status.kind !== "stale" && status.kind !== "degraded")) return [];
  return stateRows(status, input, width);
}

function pickerGroupKeys(input: PickerRenderInput): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const group of input.groups) {
    if (!seen.has(group.key) && input.rows.some((row) => row.group === group.key)) {
      seen.add(group.key);
      keys.push(group.key);
    }
  }
  for (const row of input.rows) {
    if (!seen.has(row.group)) {
      seen.add(row.group);
      keys.push(row.group);
    }
  }
  return keys;
}

function pickerGroupName(groups: readonly PickerGroup[], key: string): string {
  return groups.find((group) => group.key === key)?.title ?? key;
}

function buildBody(input: PickerRenderInput, width: number, selected: PickerItem | undefined): PickerBody {
  if (input.rows.length === 0) return { lines: emptyBodyRows(input, width), selectedLine: 0 };
  const titleWidth = pickerTitleWidth(input.rows, width);
  const lines: Row[] = noticeRows(input, width);
  let selectedLine = 0;
  for (const key of pickerGroupKeys(input)) {
    const rows = input.rows.filter((row) => row.group === key);
    lines.push(pickerGroupTitle(pickerGroupName(input.groups, key), groupCount(rows)));
    for (const row of rows) {
      if (row === selected) selectedLine = lines.length;
      lines.push(...pickerRowLines(row, { selected: row === selected, width, titleWidth, glyphs: input.glyphs }));
    }
  }
  return { lines, selectedLine };
}

function windowBody(body: PickerBody, room: number): Row[] {
  if (body.lines.length <= room) {
    const blanks = Array.from({ length: room - body.lines.length }, (): Row => ({ region: "thread", spans: [] }));
    return [...body.lines, ...blanks];
  }
  const start = Math.min(body.lines.length - room, Math.max(0, body.selectedLine - Math.floor(room / 2)));
  return body.lines.slice(start, start + room);
}
