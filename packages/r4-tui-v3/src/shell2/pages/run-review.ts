/**
 * The run form's second stage: what Enter will start (UX review
 * 2026-12-30, finding rubric-05, decision D5). Pure.
 *
 * Starting a workflow uses compute time, and Enter in the first field
 * started it at once. Enter on a field now opens this stage; Enter here
 * starts the run, Esc goes back to the fields:
 *
 * ```
 *  ▶ Start fit-residuals @1.2.0?
 *
 *    picks*   /data/long/path/picks.csv
 *    order    1
 *    project  fixture-alpha
 *
 *  this starts a run of the workflow: it uses compute time
 * ```
 *
 * Every value is whole: a long one wraps under itself (a review that cuts a
 * path reviews nothing). On a page too short for all of it the rows scroll
 * (Up, Down, PgUp, PgDn) under the head, and a last row says which rows are
 * shown (2026-12-31). A field left empty reads `not set`. Without a
 * project the row says whose applies (`RunParams.project_id` is left out
 * then and the client's configured project is used).
 */

import { safeText } from "../../../../r4-console-core/src/render/index";
import { SEP, displayWidth, pad, span, truncateSpans, type Row, type Span } from "../sessions/render-kit";
import { wrapLine } from "../viewers/wrap";
import type { RunField, RunForm } from "./types";

export const REVIEW_NOT_SET = "not set";
export const REVIEW_NO_PROJECT = "not set: your configured project is used";
export const REVIEW_WHAT = "this starts a run of the workflow: it uses compute time";
export const REVIEW_PROMPT = "nothing is sent until you press enter";

const LABEL_MAX = 24;
const INDENT = 3;

interface ReviewEntry {
  label: string;
  value: string;
  /** No value: the words are dim. */
  unset: boolean;
}

function fieldEntry(field: RunField): ReviewEntry {
  const value = safeText(field.value);
  const unset = value.trim() === "";
  return { label: safeText(field.name) + (field.required ? "*" : ""), value: unset ? REVIEW_NOT_SET : value, unset };
}

function projectEntry(form: RunForm): ReviewEntry {
  const project = safeText(form.project ?? "");
  return { label: "project", value: project === "" ? REVIEW_NO_PROJECT : project, unset: project === "" };
}

function entriesOf(form: RunForm): ReviewEntry[] {
  return [...form.fields.map(fieldEntry), projectEntry(form)];
}

function labelWidth(entries: readonly ReviewEntry[]): number {
  return Math.min(LABEL_MAX, Math.max(...entries.map((entry) => displayWidth(entry.label))));
}

/** One value: its label, then the value, continued under itself. */
function entryRows(entry: ReviewEntry, label: number, width: number): Row[] {
  const name = displayWidth(entry.label) > label ? `${[...entry.label].slice(0, label - 1).join("")}…` : entry.label;
  const head: Span[] = [pad(INDENT), span(name), pad(label - displayWidth(name) + 2)];
  const spans = [...head, span(entry.value, entry.unset ? "dim" : "bold")];
  return wrapLine(spans, width, INDENT + label + 2).map((line): Row => ({ region: "thread", spans: line.spans }));
}

function headRow(form: RunForm): Row {
  const version = form.version === "" ? "" : ` @${safeText(form.version)}`;
  return { region: "thread", spans: [span(" ▶ ", "bold"), span(`Start ${safeText(form.workflow)}${version}?`, "bold")] };
}

const blank = (): Row => ({ region: "thread", spans: [] });

/** What a short page shows of the review (2026-12-31, review of
 * rubric-05: at 40x8 no value was on screen and Enter still started). */
interface ReviewWindow {
  /** The head row is drawn. */
  head: boolean;
  /** The row that says which rows are shown, and the keys that move. */
  mark: boolean;
  /** Rows of values (and of what Enter does) on screen. */
  room: number;
}

function windowOf(height: number): ReviewWindow {
  const head = height >= 2;
  const mark = height >= 3;
  return { head, mark, room: Math.max(1, height - (head ? 1 : 0) - (mark ? 1 : 0)) };
}

/** The rows under the head: every value, then what Enter does. */
function contentRows(form: RunForm, width: number): Row[] {
  const entries = entriesOf(form);
  const label = labelWidth(entries);
  const values = entries.flatMap((entry) => entryRows(entry, label, width));
  const what = wrapLine([pad(1), span(REVIEW_WHAT, "dim")], width, 1).map((line): Row => ({ region: "thread", spans: line.spans }));
  return [...values, blank(), ...what];
}

function clampTop(top: number, rows: number, room: number): number {
  return Math.min(Math.max(0, rows - room), Math.max(0, top));
}

/** The words of the row that stands under a review that does not fit. */
export function reviewMoreText(first: number, last: number, total: number): string {
  return `up/down shows the rest${SEP}${first}-${last} of ${total}`;
}

/** A short page shows a window of the rows and says which; Up, Down, PgUp
 * and PgDn move it (`reviewScroll`). Nothing is cut out of reach. */
function scrolled(form: RunForm, content: readonly Row[], width: number, height: number): Row[] {
  const view = windowOf(height);
  const top = clampTop(form.reviewTop ?? 0, content.length, view.room);
  const shown = content.slice(top, top + view.room);
  const words = reviewMoreText(top + 1, top + shown.length, content.length);
  const mark: Row = { region: "thread", spans: truncateSpans([pad(INDENT), span(words, "dim")], width) };
  return [...(view.head ? [headRow(form)] : []), ...shown, ...(view.mark ? [mark] : [])];
}

/** The review fits `height` rows as a whole (the head, a blank, the rows). */
function fits(content: readonly Row[], height: number): boolean {
  return content.length + 2 <= height;
}

const SCROLL_STEPS: Readonly<Record<string, (room: number) => number>> = {
  up: () => -1,
  down: () => 1,
  pageup: (room) => -room,
  pagedown: (room) => room,
};

/**
 * The review's first row after a scroll key, on a page `width` by `height`;
 * undefined when `chord` is no scroll key or the review fits (the key does
 * nothing then, as before).
 */
export function reviewScroll(form: RunForm, chord: string, width: number, height: number): number | undefined {
  const step = Object.hasOwn(SCROLL_STEPS, chord) ? SCROLL_STEPS[chord] : undefined;
  if (step === undefined || height <= 0) return undefined;
  const content = contentRows(form, width);
  if (fits(content, height)) return undefined;
  const room = windowOf(height).room;
  return clampTop(clampTop(form.reviewTop ?? 0, content.length, room) + step(room), content.length, room);
}

/** The review stage as exactly `height` rows (none when it is below 1). */
export function reviewLines(form: RunForm, width: number, height: number): Row[] {
  if (height <= 0) return [];
  const content = contentRows(form, width);
  const rows = fits(content, height) ? [headRow(form), blank(), ...content] : scrolled(form, content, width, height);
  return [...rows, ...Array.from({ length: Math.max(0, height - rows.length) }, blank)];
}
