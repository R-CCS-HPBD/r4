/**
 * The serving block of a workflow run as the two consoles draw it (ADR-123
 * slice 5d/5e): the classic execution overlay and shell2's Graph viewer.
 *
 * Every word comes from `workflow-serving.ts` (held to
 * `contracts/workflow-serving/v1/cases.json`); this module only decides what
 * the consoles show of it: the step badge, the endpoint rows, one notice,
 * the `(as of run end)` mark, and whether the view is worth reading again
 * after the run ended. Pure, no clock.
 */

import {
  LIVE_STATES,
  type EndpointRow,
  type ServingState,
  type ServingView,
  endpointLine,
  endpointState,
  isEmpty,
  notice,
  servingView,
  stepBadge,
  stepState,
  summary,
} from "./workflow-serving";
import { displayWidth, sliceColumns } from "./markdown-wrap";

/** The ASCII glyph set: `NO_COLOR` set to anything (no-color.org). The
 * classic shell reads no other accessibility switch. */
export function servingAscii(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.NO_COLOR ?? "") !== "";
}

/** The view of an execution record, or null when there is nothing to draw:
 * no `serving` key (an older server: the consoles stay as they were), or
 * an empty block. An `unavailable` block is a view (it has a notice). */
export function shownServing(detail: unknown): ServingView | null {
  const view = servingView(detail);
  return view && !isEmpty(view) ? view : null;
}

/** A real endpoint stands behind the row: it has a job, or the run started
 * or reused one. Planned, refused, unknown, gone and hosted rows hold no
 * GPUs of their own, whatever their `keep` says. */
function hasEndpoint(row: EndpointRow): boolean {
  return row.jobId !== null || row.origin === "started" || row.origin === "reused";
}

/** The row's release has not finished: `pending` or `releasing`. */
function releaseOpen(row: EndpointRow): boolean {
  return row.release === "pending" || row.release === "releasing";
}

/** A row that still holds its GPUs on its own window, or whose release has
 * not finished. */
function holds(row: EndpointRow): boolean {
  if (!hasEndpoint(row)) return false;
  if (releaseOpen(row)) return true;
  return row.keep === "window" && LIVE_STATES.has(endpointState(row)[0]);
}

/** A row that may outlive the run: a real endpoint on its own window, or
 * one whose release has not finished. */
function outlives(row: EndpointRow): boolean {
  return hasEndpoint(row) && (row.keep === "window" || releaseOpen(row));
}

/** Worth reading again after the run ended: a `keep:window` row is still
 * live, or a `keep:run` row waits for (or is in) its release. */
export function servingLive(view: ServingView | null): boolean {
  return view !== null && view.endpoints.some(holds);
}

/** The run has ended and a row outlives it: what the section shows is as
 * of the run's end, and the endpoint itself may have moved on. */
export function asOfRunEnd(view: ServingView | null): boolean {
  return view !== null && view.runTerminal && view.endpoints.some(outlives);
}

/** `serving (1/2 ready)`, `serving`, plus ` (as of run end)`. */
export function servingHeader(view: ServingView): string {
  const counted = summary(view).replace(/^serving /, "");
  const head = counted ? `serving (${counted})` : "serving";
  return asOfRunEnd(view) ? `${head} (as of run end)` : head;
}

/** The notice line of an unavailable block; "" otherwise. */
export function servingNotice(view: ServingView): string {
  return view.unavailable ? notice(view) : "";
}

/** `text` cut to `width` display cells (a wide CJK character counts two),
 * the last one `…`; the shared `fit` counts code points. */
export function fitCells(text: string, width: number): string {
  if (displayWidth(text) <= width) return text;
  if (width <= 1) return "…".slice(0, Math.max(width, 0));
  return `${sliceColumns(text, width - 1)}…`;
}

/** A formatted badge or line without its glyph and the blank after it, for
 * a renderer that draws (and styles) the glyph itself. */
export function afterGlyph(text: string): string {
  return Array.from(text).slice(2).join("");
}

/** One serve badge or endpoint row, split for a renderer: the state (its
 * glyph) and the words after the glyph. */
export interface ServeParts {
  readonly state: ServingState;
  readonly text: string;
}

/** The serve badge of `step`, split; null when the view does not name it. */
export function stepServeParts(view: ServingView, step: string): ServeParts | null {
  const state = stepState(view, step);
  return state ? { state: state[0], text: afterGlyph(stepBadge(view, step)) } : null;
}

/** An endpoint row's line, split. */
export function endpointParts(row: EndpointRow): ServeParts {
  return { state: endpointState(row)[0], text: afterGlyph(endpointLine(row)) };
}
