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
import { verbFooterKeys, menuRows } from "../menu/render";
import { type Pane, type PaneChrome, READ_ONLY, hintPrompt, paneScreen } from "../pane";
import type { Screen } from "../state/screen";
import { cleanText, terminalText } from "./clean";
import { agentLines, agentLogBody } from "./render-agent";
import { btwBody } from "./render-btw";
import { citationLines } from "./render-citation";
import { type DagOptions, dagBody } from "./render-dag";
import { jobLines } from "./render-job";
import { listCursor, rowOpen } from "./list-keys";
import { loopLines } from "./render-loop";
import { planRunLines } from "./render-plan-run";
import { teamLines } from "./render-team";
import { type ResultsView, resultsLines } from "./render-results";
import { type TracesView, tracesLines } from "./render-traces";
import { wrapLine } from "./wrap";
import { diffLines } from "./render-diff";
import { textLines } from "./render-text";
import type { CitationView, DagModel, DagServe, DagServing, JobView, ViewerContent, ViewerItem, ViewerList, ViewerState, ViewerTarget } from "./types";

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
  // 2026-12-24 (next-shell parity, teams).
  team: "Team",
  loop: "Loop",
  planrun: "Plan run",
  traces: "Traces",
  runlog: "Log",
  results: "Results",
  shell: "Terminal",
  // 2026-12-25.
  agent: "Sub-agent",
  agentlog: "Events",
  btw: "Side questions",
};
/** The word of a kind at the right of the head row, where it is not the
 * kind's own name (2026-12-24). */
const KIND_WORDS: Readonly<Partial<Record<ViewerTarget["kind"], string>>> = { dag: "run", runlog: "log", planrun: "plan run", agent: "sub-agent", agentlog: "events", btw: "/btw" };
export const BORDER = "│";
export const BORDER_ASCII = "|";

export interface FrameInput extends DagOptions {
  /** Columns of the viewer, its border included. */
  width: number;
  /** Rows of the viewer, its head row included. */
  height: number;
  /** A column beside the Thread: every row starts with the border. */
  border: boolean;
  /** Where the thing is among its like (`2 of 5`, a turn's citations). */
  place?: string;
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
  /** The rows of a list viewer. */
  items?: readonly ViewerItem[];
}

/** The footer keys of the viewer on screen; without one, the default.
 * A read that failed names F5. While the verb menu is open the footer is
 * its verbs. Else (2026-12-24): `. actions` (the verb menu; `read again` is
 * one of its verbs, and F5 still reloads), then Enter where the viewer has
 * a column beside the Thread (`zoomable`: `enter wide` in the column,
 * `enter side` on the whole page) or the scroll keys where it has not,
 * then Esc. */
export function viewerFooterKeys(state?: ViewerState | null, zoomable = false): readonly string[] {
  if (!state) return VIEWER_KEYS;
  // 2026-12-24: a viewer opened from another (a run's traces from its
  // graph) goes back to it on Esc, and the footer says so; so does one
  // opened from the Tasks list or a page (2026-12-25).
  const esc = state.back === undefined && state.origin === undefined ? KEY.close : KEY.back;
  if (state.load.phase === "error") return [KEY.retry, esc];
  if (state.menu) return verbFooterKeys(state.menu.items);
  if (previewOnly(state)) return [KEY.retry, KEY.actions, esc];
  return [KEY.actions, middleKey(state, zoomable), esc];
}

/** The kinds read to their end: `end follow` is worth more than the paging. */
const TAIL_KINDS: ReadonlySet<ViewerTarget["kind"]> = new Set(["log", "runlog"]);

/** A citation that shows only its row's preview: F5 asks for the passage. */
function previewOnly(state: ViewerState): boolean {
  return state.load.phase === "ready" && state.load.content.kind === "citation" && state.load.content.citation.unread !== undefined;
}

/** The rows of a list viewer as key and "starts open". */
function rowsOf(content: ViewerContent): Array<[string, boolean]> {
  if (content.kind === "agentlog") return content.log.events.map((event) => [String(event.id), false]);
  return content.kind === "btw" ? content.asked.map((one, index) => [String(one.id), index === 0]) : [];
}

/** What Enter does to the row under the focus bar; undefined: no rows. */
function rowKey(state: ViewerState): string | undefined {
  const rows = state.load.phase === "ready" ? rowsOf(state.load.content) : [];
  const row = rows[listCursor(state.list, rows.length)];
  if (row === undefined) return undefined;
  return rowOpen(state.list, row[0], row[1]) ? KEY.fold : KEY.open;
}

function middleKey(state: ViewerState, zoomable: boolean): string {
  const row = rowKey(state);
  if (row !== undefined) return row;
  if (zoomable) return state.zoom === true ? KEY.side : KEY.wide;
  return TAIL_KINDS.has(state.target.kind) ? KEY.follow : KEY.pageScroll;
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

/** Every string field of a flat view cleaned; other fields as they are. */
function cleanStrings<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, typeof one === "string" ? safeWire(one) : one])) as T;
}

/** The state row's words (a step name, an error's first line), cleaned. */
function cleanAttention(model: DagModel): Pick<DagModel, "attention"> {
  return model.attention === undefined ? {} : { attention: cleanStrings(model.attention) };
}

function cleanModel(model: DagModel): DagModel {
  const steps = model.steps.map((step) => ({
    ...step,
    name: safeText(step.name),
    dependsOn: step.dependsOn.map((d) => safeText(d)),
    ...cleanOptional("status", step.status),
    ...cleanOptional("detail", step.detail),
    ...cleanOptional("error", step.error),
    ...(step.serve === undefined ? {} : { serve: cleanServe(step.serve) }),
  }));
  const extras = { ...cleanOptional("label", model.label), ...cleanOptional("cost", model.cost), ...cleanOptional("note", model.note), ...cleanServing(model.serving) };
  const identity = { ...(model.facts === undefined ? {} : { facts: cleanStrings(model.facts) }), ...cleanAttention(model) };
  return { ...model, runId: safeText(model.runId), workflow: safeText(model.workflow), status: safeText(model.status), steps, ...extras, ...identity };
}

function cleanJob(job: JobView): JobView {
  const one = (text: string): string => safeText(cleanText(text));
  const attempts = job.attempts.map((a) => ({ no: one(a.no), status: one(a.status), backend: one(a.backend), startedAt: one(a.startedAt), endedAt: one(a.endedAt), detail: one(a.detail) }));
  const facts = job.facts === undefined ? {} : { facts: job.facts.map(cleanStrings) };
  return { ...cleanStrings(job), jobId: one(job.jobId), status: one(job.status), type: one(job.type), attempts, traces: job.traces === null ? null : job.traces.map(one), ...facts };
}

function cleanTraces(view: TracesView): TracesView {
  return { ...view, of: safeWire(view.of), rows: view.rows.map(cleanStrings) };
}

function cleanResults(view: ResultsView): ResultsView {
  const outputs = view.outputs.map((output) => ({ name: safeWire(output.name), key: safeWire(output.key), facts: output.facts.map(safeWire) }));
  const downloaded = view.downloaded === undefined ? {} : { downloaded: view.downloaded.map(safeWire) };
  return { ...cleanStrings(view), facts: view.facts.map(cleanStrings), outputs, ...downloaded };
}

function cleanCitation(c: CitationView): CitationView {
  return { ...c, title: safeText(c.title), sourceId: safeText(c.sourceId), artifactId: safeText(c.artifactId), text: cleanText(c.text), ...cleanOptional("unread", c.unread) };
}

/** A body, and the line a live view keeps on screen (a run's running step). */
export interface ViewerBody {
  lines: Line[];
  anchor?: number;
  /** A run's drawing ends at this line (`DagBody.drawnTo`). */
  drawnTo?: number;
  /** The rows of a list viewer. */
  items?: readonly ViewerItem[];
}

type BodyOptions = DagOptions & { list?: ViewerList };
type BodyBuilder = (target: ViewerTarget, content: ViewerContent, width: number, options: BodyOptions) => ViewerBody;

const lines = (body: Line[]): ViewerBody => ({ lines: body });

const BODY: Readonly<Record<ViewerContent["kind"], BodyBuilder>> = {
  text: (target, content, width) => lines(textBody(target, (content as Extract<ViewerContent, { kind: "text" }>).text, width)),
  diff: (_target, content, width) => lines(diffLines(cleanText((content as Extract<ViewerContent, { kind: "diff" }>).diffText), width)),
  dag: (_target, content, width, options) => dagBody(cleanModel((content as Extract<ViewerContent, { kind: "dag" }>).model), width, options),
  job: (_target, content, width, options) => lines(jobLines(cleanJob((content as Extract<ViewerContent, { kind: "job" }>).job), width, options)),
  citation: (_target, content, width) => lines(citationLines(cleanCitation((content as Extract<ViewerContent, { kind: "citation" }>).citation), width)),
  traces: (_target, content, width, options) => lines(tracesLines(cleanTraces((content as Extract<ViewerContent, { kind: "traces" }>).traces), width, options)),
  results: (_target, content, width, options) => lines(resultsLines(cleanResults((content as Extract<ViewerContent, { kind: "results" }>).results), width, options)),
  // 2026-12-24 (next-shell parity, teams): these three make their own text
  // safe (`render-team.ts` `safe`), row by row.
  team: (_target, content, width, options) => lines(teamLines((content as Extract<ViewerContent, { kind: "team" }>).team, width, options)),
  loop: (_target, content, width, options) => lines(loopLines((content as Extract<ViewerContent, { kind: "loop" }>).loop, width, options)),
  planrun: (_target, content, width, options) => lines(planRunLines((content as Extract<ViewerContent, { kind: "planrun" }>).run, width, options)),
  // 2026-12-25: these make their own text safe too.
  agent: (_target, content, width, options) => lines(agentLines((content as Extract<ViewerContent, { kind: "agent" }>).agent, width, options)),
  agentlog: (_target, content, width, options) => agentLogBody((content as Extract<ViewerContent, { kind: "agentlog" }>).log, width, options),
  btw: (_target, content, width, options) => btwBody((content as Extract<ViewerContent, { kind: "btw" }>).asked, width, options),
};

/** Continuation rows of a wrapped failure are indented this far (P16). */
export const FAILED_INDENT = 2;

/** What the head row says of a read that failed (UX review 2026-12-30,
 * finding rubric-17): beside the kind it read `run · failed`, as if the
 * run had failed; it is the read that did. */
export const COULD_NOT_LOAD = "could not load";

/** What a viewer shows, in the sentence `could not load the <thing>`,
 * where it is not the head row's word for the kind. */
const THING_WORDS: Readonly<Partial<Record<ViewerTarget["kind"], string>>> = { btw: "side questions", shell: "terminal" };

function thingOf(kind: ViewerTarget["kind"]): string {
  return THING_WORDS[kind] ?? KIND_WORDS[kind] ?? kind;
}

/** `✗ could not load the run: <why> · f5 retry` (rubric-17). The words are
 * the read's, never the state of the thing. A reason wider than the row
 * wraps at its words, so an id in it is not cut in two (`execution wf-f` /
 * `ixture-01`); the row then leaves `f5 retry` to the footer, which names
 * it while the viewer has the keys (decision D6: one sentence, the detail,
 * one next step). */
function couldNotLoadLines(target: ViewerTarget, message: string, width: number, options: GlyphOptions): Line[] {
  const head = `${COULD_NOT_LOAD} the ${thingOf(target.kind)}`;
  const mark = stateRowSpans({ kind: "error" }, { ...options, width: Number.MAX_SAFE_INTEGER, indent: 0 })[1] ?? span("✗ ", "failed");
  const said = [mark, span(message === "" ? head : `${head}: ${message}`, "failed")];
  const whole = [...said, span(`${SEP}${KEY.retry}`, "dim")];
  return spansWidth(whole) <= width ? [{ spans: whole }] : wrapLine(said, width, FAILED_INDENT);
}

/** A state row whose reason is never cut: `stale`, `degraded` (a read
 * that failed outright is `couldNotLoadLines`). */
function stateLines(kind: "stale" | "degraded", message: string, width: number, options: GlyphOptions): Line[] {
  const wide = { ...options, width: Number.MAX_SAFE_INTEGER, indent: 0 };
  const whole = stateRowSpans({ kind, text: message, ...(kind === "degraded" ? {} : { retry: KEY.retry }) }, wide);
  if (spansWidth(whole) <= width) return [{ spans: whole }];
  const bare = stateRowSpans({ kind, text: message }, wide);
  return spansWidth(bare) <= width ? [{ spans: bare }] : wrapLine(bare, width, FAILED_INDENT);
}

/** The rows between the head and the body (2026-12-25): the content is an
 * older read's and why, and where it came from. They do not scroll, so a
 * log that follows its tail shows them too. */
function noticeLines(state: ViewerState, width: number, options: GlyphOptions): Line[] {
  const { load } = state;
  if (load.phase !== "ready") return [];
  const stale = load.stale === undefined ? [] : stateLines("stale", cleanText(load.stale), width, options);
  const note = load.note === undefined ? [] : stateLines("degraded", cleanText(load.note), width, options);
  return [...stale, ...note];
}

/** The body of the viewer, `width` columns wide, before it is windowed,
 * and the line a live view keeps on screen. */
export function viewerBody(state: ViewerState, width: number, options: DagOptions = {}): ViewerBody {
  const { load } = state;
  // The core's one state row (glyph plus word): `⠋ loading…`, and for a
  // read that failed `✗ failed: <why> · f5 retry` (F5 is the viewer's reload).
  if (load.phase === "loading") return lines([{ spans: stateRowSpans({ kind: "loading" }, { ...options, width, indent: 0 }) }]);
  if (load.phase === "error") return lines(couldNotLoadLines(state.target, cleanText(load.message), width, options));
  return BODY[load.content.kind](state.target, load.content, width, { ...options, list: state.list });
}

/** The lines of `viewerBody`. */
export function bodyLines(state: ViewerState, width: number, options: DagOptions = {}): Line[] {
  return viewerBody(state, width, options).lines;
}

/** Only a log follows its tail: End on a graph is a place in it, and said
 * `following` of a run that had failed (2026-12-25). */
function position(state: ViewerState, top: number, page: number, lines: number): string {
  if (state.load.phase !== "ready") return state.load.phase === "loading" ? "loading" : COULD_NOT_LOAD;
  if (lines <= page) return `${lines} lines`;
  const end = Math.min(lines, top + page);
  return `${top + 1}–${end} of ${lines}${state.follow && TAIL_KINDS.has(state.target.kind) ? `${SEP}following` : ""}`;
}

/** The head row's spans: ` ▤ <title>` and, at the right, `<kind> · <where>`
 * (`citation 2 of 5 · 12 lines` with a `place`). */
export function viewerHead(state: ViewerState, width: number, top: number, page: number, lines: number, place = ""): Span[] {
  const left = [span(` ${MARK.artifact} `, "bold"), span(safeText(cleanText(state.target.title)), "bold")];
  const right = [span(`${KIND_WORDS[state.target.kind] ?? state.target.kind}${place === "" ? "" : ` ${place}`}${SEP}${position(state, top, page, lines)}`, "dim")];
  return justify(left, right, width);
}

/** Rows kept under the anchor (a step's detail rows). */
export const ANCHOR_BELOW = 2;

/** The first line shown: the tail when `follow`; else, for a body with an
 * anchor the user has not scrolled away from (a live run's running step,
 * 2026-12-24), the least top that has the anchor and `ANCHOR_BELOW` rows
 * under it on screen, so as much of the head as fits stays above (none of
 * it is given up while the run's whole drawing is on the first page: the
 * running step is marked there); else `scroll`. */
function topOf(state: ViewerState, page: number, body: ViewerBody): number {
  const max = Math.max(0, body.lines.length - page);
  if (state.follow) return max;
  if (body.anchor !== undefined && state.moved !== true) return Math.min(max, anchorTop(page, body.anchor, body.drawnTo));
  return Math.min(max, Math.max(0, Math.floor(state.scroll)));
}

function anchorTop(page: number, anchor: number, drawnTo: number | undefined): number {
  if (drawnTo !== undefined && drawnTo < page) return 0;
  return Math.max(0, anchor + ANCHOR_BELOW + 1 - page);
}

/** The viewer as rows: the head, then the body from the first line shown
 * (the tail when `follow`). */
export function viewerFrame(state: ViewerState, input: FrameInput): ViewerWindow {
  const height = Math.floor(input.height);
  const cols = Math.max(1, Math.floor(input.width) - (input.border ? 1 : 0));
  const whole = viewerBody(state, cols, input);
  const body = whole.lines;
  const lead: Span[] = input.border ? [span(input.ascii ? BORDER_ASCII : BORDER, "border")] : [];
  // The open verb menu keeps the viewer's last rows (never the head row,
  // and one body row stays above it when there is room).
  const menu = menuTail(state, cols, Math.max(0, height - 2), lead, input.ascii === true);
  // At least one body row stays under them.
  const notices = noticeLines(state, cols, input).slice(0, Math.max(0, height - 2 - menu.length));
  const room = Math.max(0, height - 1 - menu.length - notices.length);
  const page = Math.max(1, room);
  const top = topOf(state, page, whole);
  if (height < 1) return { rows: [], top, page, lines: body.length };
  const head: Row = { region: "thread", spans: [...lead, ...viewerHead(state, cols, top, page, body.length, input.place)] };
  const rest = Array.from({ length: room }, (_, index): Row => {
    const line = body[top + index];
    return { region: "thread", spans: line ? [...lead, ...truncateSpans(line.spans, cols)] : [...lead] };
  });
  const above = notices.map((line): Row => ({ region: "thread", spans: [...lead, ...truncateSpans(line.spans, cols)] }));
  return { rows: [head, ...above, ...rest, ...menu], top, page, lines: body.length, items: whole.items };
}

/** The rows of the open verb menu, at most `room` of them (a menu taller
 * than the viewer keeps its title and first items). */
function menuTail(state: ViewerState, cols: number, room: number, lead: readonly Span[], ascii: boolean): Row[] {
  if (!state.menu) return [];
  return menuRows(state.menu, cols, { ascii })
    .slice(0, room)
    .map((row): Row => ({ region: "thread", spans: [...lead, ...row.spans] }));
}

// A read that failed has no chip (2026-12-30, UX review rubric-17): the
// core's word for it is `failed`, and `Graph ✗ failed` over a run read as
// a failed run. The viewer's own head row, one row below, says `run ·
// could not load`, and its body says why.
const CHIPS: Readonly<Record<ViewerState["load"]["phase"], Pane["state"]>> = { loading: "loading", error: undefined, ready: undefined };

/** The header's word for the read: a read again that failed is `stale`. */
function chipOf(load: ViewerState["load"]): Pane["state"] {
  return load.phase === "ready" && load.stale !== undefined ? "stale" : CHIPS[load.phase];
}

/** A viewer page under 120 columns, as a pane (`../pane.ts`, lane ux
 * 2026-12-04): `project › File` and the state of the read in the header,
 * the viewer (its head row and body) in place of the Thread, live line and
 * dock, `read-only` in place of the composer, the viewer's keys and the
 * help key in the footer. `base` is the frame under it (`paneBase`). */
export function viewerPageScreen(base: Screen, rows: readonly Row[], state: ViewerState, chrome: PaneChrome, width: number, zoomable = false): Screen {
  const pane: Pane = {
    crumbs: [VIEWER_CRUMBS[state.target.kind]],
    state: chipOf(state.load),
    body: rows,
    prompt: hintPrompt(READ_ONLY),
    keys: viewerFooterKeys(state, zoomable),
    help: helpKey("typing"),
  };
  return paneScreen(base, pane, chrome, width);
}
