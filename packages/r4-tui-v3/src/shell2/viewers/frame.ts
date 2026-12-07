/**
 * The viewer as rows (lane UX-S6b): the head row, then a window of the body.
 * Pure. Every text off the wire is cleaned here (`clean.ts`) before a
 * renderer sees it, so no renderer has to be trusted with a control
 * character.
 */

import {
  type GlyphOptions,
  type Line,
  MARK,
  type Row,
  SEP,
  type Span,
  justify,
  safeText,
  span,
  spansWidth,
  stateRowSpans,
  truncateSpans,
} from "../../../../r4-console-core/src/render/index";
import { KEY, helpKey } from "../keys-vocab";
import { type Pane, type PaneChrome, READ_ONLY, hintPrompt, paneScreen } from "../pane";
import type { Screen } from "../state/screen";
import { cleanText, terminalText } from "./clean";
import { citationLines } from "./render-citation";
import { dagLines } from "./render-dag";
import { jobLines } from "./render-job";
import { wrapColumns } from "./wrap";
import { diffLines } from "./render-diff";
import { textLines } from "./render-text";
import type { CitationView, DagModel, DagServe, DagServing, JobView, ViewerContent, ViewerState, ViewerTarget } from "./types";

/** The footer keys while a viewer has them (`../keys-vocab.ts`): three,
 * then the help key. Ctrl+T (the Tasks list over the viewer) and End
 * (follow) still work and are on the help page; a footer names at most
 * three keys (until 2026-12-04 it named five). */
export const VIEWER_KEYS: readonly string[] = [KEY.pageScroll, KEY.reload, KEY.close];
/** A log is read to its end: `end follow` is worth more than the paging. */
export const LOG_VIEWER_KEYS: readonly string[] = [KEY.follow, KEY.reload, KEY.close];
/** A read that failed: F5 asks again. */
export const FAILED_VIEWER_KEYS: readonly string[] = [KEY.retry, KEY.close];
/** What the state row of a read on its way says (the core's `loading`). */
export const LOADING = "loading…";
/** The header crumb of a viewer page, by what it shows. */
export const VIEWER_CRUMBS: Readonly<Record<ViewerTarget["kind"], string>> = {
  file: "File",
  diff: "Diff",
  dag: "Graph",
  log: "Log",
  job: "Job",
  report: "Report",
  terminal: "Terminal",
  citation: "Citation",
};
export const BORDER = "│";
export const BORDER_ASCII = "|";

export interface FrameInput extends GlyphOptions {
  /** Columns of the viewer, its border included. */
  width: number;
  /** Rows of the viewer, its head row included. */
  height: number;
  /** A column beside the Thread: every row starts with the border. */
  border: boolean;
}

export interface ViewerWindow {
  /** Exactly `input.height` rows (none below 1). */
  rows: Row[];
  /** The first body line shown. */
  top: number;
  /** Body rows on screen. */
  page: number;
  /** Body lines in all. */
  lines: number;
}

/** The footer keys of the viewer on screen; without one, the default. */
export function viewerFooterKeys(state?: ViewerState | null): readonly string[] {
  if (state?.load.phase === "error") return FAILED_VIEWER_KEYS;
  return state?.target.kind === "log" ? LOG_VIEWER_KEYS : VIEWER_KEYS;
}

function textBody(target: ViewerTarget, text: string, width: number): Line[] {
  if (target.kind === "terminal") return textLines(terminalText(text), width);
  if (target.kind === "file") return textLines(cleanText(text), width, { numbers: true });
  return textLines(cleanText(text), width);
}

/** An optional field cleaned; absent stays absent. */
function cleanOptional<K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> {
  return value === undefined ? {} : ({ [key]: safeText(cleanText(value)) } as Partial<Record<K, string>>);
}

/** One text of the view off the wire, made safe to paint. */
function safeWire(text: string): string {
  return safeText(cleanText(text));
}

function cleanServe(serve: DagServe): DagServe {
  return { state: serve.state, text: safeWire(serve.text) };
}

/** The serving section (ADR-123 slice 5e), every string cleaned; absent
 * stays absent. */
function cleanServing(serving: DagServing | undefined): Pick<DagModel, "serving"> {
  if (serving === undefined) return {};
  const rows = serving.rows.map(cleanServe);
  return { serving: { ...serving, summary: safeWire(serving.summary), note: safeWire(serving.note), rows } };
}

function cleanModel(model: DagModel): DagModel {
  const steps = model.steps.map((step) => ({
    ...step,
    name: safeText(step.name),
    dependsOn: step.dependsOn.map((d) => safeText(d)),
    ...cleanOptional("detail", step.detail),
    ...(step.serve === undefined ? {} : { serve: cleanServe(step.serve) }),
  }));
  const extras = { ...cleanOptional("label", model.label), ...cleanOptional("cost", model.cost), ...cleanServing(model.serving) };
  return { ...model, runId: safeText(model.runId), workflow: safeText(model.workflow), status: safeText(model.status), steps, ...extras };
}

function cleanJob(job: JobView): JobView {
  const one = (text: string): string => safeText(cleanText(text));
  const attempts = job.attempts.map((a) => ({ no: one(a.no), status: one(a.status), backend: one(a.backend), startedAt: one(a.startedAt), endedAt: one(a.endedAt), detail: one(a.detail) }));
  return { jobId: one(job.jobId), status: one(job.status), type: one(job.type), attempts, traces: job.traces === null ? null : job.traces.map(one) };
}

function cleanCitation(c: CitationView): CitationView {
  return { ...c, title: safeText(c.title), sourceId: safeText(c.sourceId), artifactId: safeText(c.artifactId), text: cleanText(c.text) };
}

type BodyBuilder = (target: ViewerTarget, content: ViewerContent, width: number, options: GlyphOptions) => Line[];

const BODY: Readonly<Record<ViewerContent["kind"], BodyBuilder>> = {
  text: (target, content, width) => textBody(target, (content as Extract<ViewerContent, { kind: "text" }>).text, width),
  diff: (_target, content, width) => diffLines(cleanText((content as Extract<ViewerContent, { kind: "diff" }>).diffText), width),
  dag: (_target, content, width, options) => dagLines(cleanModel((content as Extract<ViewerContent, { kind: "dag" }>).model), width, options),
  job: (_target, content, width, options) => jobLines(cleanJob((content as Extract<ViewerContent, { kind: "job" }>).job), width, options),
  citation: (_target, content, width) => citationLines(cleanCitation((content as Extract<ViewerContent, { kind: "citation" }>).citation), width),
};

/** Continuation rows of a wrapped failure are indented this far (P16). */
export const FAILED_INDENT = 2;

/** The state rows of a read that failed. A viewer in a narrow column (the
 * drawer is 40) gives the row to the reason: the footer names `f5 retry`
 * while the viewer has the keys, so the row repeats it only when both fit.
 * A reason wider than the row wraps onto rows indented by `FAILED_INDENT`
 * (2026-12-04, P16: it was cut at the edge). */
function failedLines(message: string, width: number, options: GlyphOptions): Line[] {
  const wide = { ...options, width: Number.MAX_SAFE_INTEGER, indent: 0 };
  const whole = stateRowSpans({ kind: "error", text: message, retry: KEY.retry }, wide);
  if (spansWidth(whole) <= width) return [{ spans: whole }];
  const bare = stateRowSpans({ kind: "error", text: message }, wide);
  if (spansWidth(bare) <= width) return [{ spans: bare }];
  // The columns before the reason: the mark and `failed: `.
  const lead = spansWidth(bare) - spansWidth([span(message)]);
  const first = wrapColumns(message, Math.max(1, width - lead))[0] ?? "";
  const rest = message.slice(first.length).trimStart();
  const tail = wrapColumns(rest, Math.max(1, width - FAILED_INDENT)).filter((row) => row !== "");
  return [
    { spans: stateRowSpans({ kind: "error", text: first }, { ...options, width, indent: 0 }) },
    ...tail.map((row) => ({ spans: [span(" ".repeat(FAILED_INDENT) + row, "failed")] })),
  ];
}

/** The body of the viewer, `width` columns wide, before it is windowed. */
export function bodyLines(state: ViewerState, width: number, options: GlyphOptions = {}): Line[] {
  const { load } = state;
  // The core's one state row (glyph plus word): `⠋ loading…`, and for a
  // read that failed `✗ failed: <why> · f5 retry` (F5 is the viewer's reload).
  if (load.phase === "loading") return [{ spans: stateRowSpans({ kind: "loading" }, { ...options, width, indent: 0 }) }];
  if (load.phase === "error") return failedLines(cleanText(load.message), width, options);
  return BODY[load.content.kind](state.target, load.content, width, options);
}

function position(state: ViewerState, top: number, page: number, lines: number): string {
  if (state.load.phase !== "ready") return state.load.phase === "loading" ? "loading" : "failed";
  if (lines <= page) return `${lines} lines`;
  const end = Math.min(lines, top + page);
  return `${top + 1}–${end} of ${lines}${state.follow ? `${SEP}following` : ""}`;
}

/** The head row's spans: ` ▤ <title>` and, at the right, `<kind> · <where>`. */
export function viewerHead(state: ViewerState, width: number, top: number, page: number, lines: number): Span[] {
  const left = [span(` ${MARK.artifact} ${safeText(cleanText(state.target.title))}`, "bold")];
  const right = [span(`${state.target.kind}${SEP}${position(state, top, page, lines)}`, "dim")];
  return justify(left, right, width);
}

function topOf(state: ViewerState, page: number, lines: number): number {
  const max = Math.max(0, lines - page);
  return state.follow ? max : Math.min(max, Math.max(0, Math.floor(state.scroll)));
}

/** The viewer as rows: the head, then the body from the first line shown
 * (the tail when `follow`). */
export function viewerFrame(state: ViewerState, input: FrameInput): ViewerWindow {
  const height = Math.floor(input.height);
  const cols = Math.max(1, Math.floor(input.width) - (input.border ? 1 : 0));
  const body = bodyLines(state, cols, input);
  const page = Math.max(1, height - 1);
  const top = topOf(state, page, body.length);
  if (height < 1) return { rows: [], top, page, lines: body.length };
  const lead: Span[] = input.border ? [span(input.ascii ? BORDER_ASCII : BORDER, "border")] : [];
  const head: Row = { region: "thread", spans: [...lead, ...viewerHead(state, cols, top, page, body.length)] };
  const rest = Array.from({ length: height - 1 }, (_, index): Row => {
    const line = body[top + index];
    return { region: "thread", spans: line ? [...lead, ...truncateSpans(line.spans, cols)] : [...lead] };
  });
  return { rows: [head, ...rest], top, page, lines: body.length };
}

const CHIPS: Readonly<Record<ViewerState["load"]["phase"], Pane["state"]>> = { loading: "loading", error: "error", ready: undefined };

/** A viewer page under 120 columns, as a pane (`../pane.ts`, lane ux
 * 2026-12-04): `project › File` and the state of the read in the header,
 * the viewer (its head row and body) in place of the Thread, live line and
 * dock, `read-only` in place of the composer, the viewer's keys and the
 * help key in the footer. `base` is the frame under it (`paneBase`). */
export function viewerPageScreen(base: Screen, rows: readonly Row[], state: ViewerState, chrome: PaneChrome, width: number): Screen {
  const pane: Pane = {
    crumbs: [VIEWER_CRUMBS[state.target.kind]],
    state: CHIPS[state.load.phase],
    body: rows,
    prompt: hintPrompt(READ_ONLY),
    keys: viewerFooterKeys(state),
    help: helpKey("typing"),
  };
  return paneScreen(base, pane, chrome, width);
}
