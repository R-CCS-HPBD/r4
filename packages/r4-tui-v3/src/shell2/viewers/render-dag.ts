/**
 * The body of the run viewer (lane UX-S6b, task ux-s6b-04; rewritten by
 * lane runs on 2026-12-24): one document that answers "what is this run,
 * where is it, what did it cost, what came out". One glyph table for the
 * drawing and the list (plan section 2.4, wide mockup): both take the glyph
 * of a step from `stepGlyph`, which is the core's `stateGlyph`. Pure.
 *
 * Until 2026-12-24 the body was the summary, the drawing, one row per step
 * and the cost line: the run's id, start, owner and project, a gate that
 * waited, the failed step's error and the server's own step total were not
 * on it (audit WJ-04, WJ-09, WJ-21).
 */

import { type GlyphOptions, type Line, SEP, type Span, type Style, asciiText, pad, span, spansWidth, formatStamp, stateGlyph, truncateSpans } from "../../../../r4-console-core/src/render/index";
import { elapsedLabel, plainStatus } from "../../../../r4-console-core/src/tasks/index";
import { displayWidth } from "../../../../r4-console-core/src/lib/markdown-wrap";
import { renderDag } from "../../lib/dag-layout";
import { glyph as servingGlyph } from "../../lib/workflow-serving";
import { stepState } from "./dag-model";
import type { DagModel, DagServe, DagServing, DagStepView, RunAttention, RunFacts } from "./types";
import type { WorkflowChunk } from "../../bridge/rpc-types.gen";
import { wrapLine, wrapParts } from "./wrap";

/** Label budgets tried in turn until the drawing fits the width. */
export const LABEL_BUDGETS: readonly number[] = [28, 18, 12];
/** The body of a run that reported no step. */
export const NO_STEPS = "no steps reported yet";
/** D-77's display bound for the classic overlay's chunk-family wording. */
const MAX_CHUNK_ROWS = 12;
/** From this width a step's detail is beside its name; under it, on rows of
 * its own below the name. */
export const WIDE_FROM = 100;
/** A run id longer than this is shown by its first `ID_SHORT` characters
 * (`copy run id` gives all of it). */
export const ID_WHOLE_MAX = 16;
export const ID_SHORT = 12;
/** Detail rows under a step start this many columns in. */
export const DETAIL_INDENT = 4;
/** The widest name column of the wide step list. */
export const NAME_COLUMN_MAX = 44;

export interface DagOptions extends GlyphOptions {
  /** The console's clock, epoch milliseconds: a live run's elapsed time.
   * Absent: a live run shows none. */
  now?: number;
  /** Minutes east of UTC for the start time; absent: UTC. */
  utcOffsetMin?: number;
}

/** The body and the row a live run keeps on screen. */
export interface DagBody {
  lines: Line[];
  /** The index in `lines` of the step that runs now (else of the step that
   * waits for the user); absent when no step does. */
  anchor?: number;
  /** The index in `lines` of the drawing's last row; absent when nothing is
   * drawn. While the whole drawing is on the first page the running step is
   * on screen there, marked, together with the head: the viewer does not
   * scroll to `anchor` (2026-12-24: at 80x24 a five-step run opened four
   * rows down, and the head with the status and the gate that waits was
   * the part scrolled away). */
  drawnTo?: number;
}

/** The glyph of a step: `stateGlyph(step.state, options)`. */
export function stepGlyph(step: Pick<DagStepView, "state">, options: GlyphOptions = {}): string {
  return stateGlyph(step.state, options);
}

const sep = (): Span => span(SEP, "dim");

/** The run id as the head shows it. */
export function shortRunId(id: string): string {
  return id.length > ID_WHOLE_MAX ? id.slice(0, ID_SHORT) : id;
}

/** `2026-10-24 10:00` of an epoch time, `utcOffsetMin` minutes east of UTC. */
export function stampLabel(at: number, utcOffsetMin = 0): string {
  return formatStamp(at, utcOffsetMin);
}

/** How long the run took, or has run so far; "" when the record has no
 * start, or the run is live and there is no clock. */
function elapsedText(facts: RunFacts | undefined, options: DagOptions): string {
  const start = facts?.startedAt;
  const end = facts?.finishedAt ?? options.now;
  return start === undefined || end === undefined || end < start ? "" : elapsedLabel(end - start);
}

function dimPart(text: string): Span[] {
  return text === "" ? [] : [span(text, "dim")];
}

/** The head: `name@version · state · elapsed · id`. */
function headLines(model: DagModel, w: number, options: DagOptions): Line[] {
  const name = model.label ?? (model.workflow || model.runId);
  // The words of the status as the step list says them (`waiting for approval`).
  const state = model.status === "" ? [] : [span(statusWord({ state: "running", status: model.status }) || model.status, stepState(model.status))];
  const id = name === model.runId ? "" : shortRunId(model.runId);
  return wrapParts([[span(name, "bold")], state, dimPart(elapsedText(model.facts, options)), dimPart(id)], w, sep());
}

function prefixed(word: string, value: string | undefined): string {
  return value === undefined || value === "" ? "" : `${word} ${value}`;
}

/** The facts under the head: start, owner, project, code digest, job. */
function factLines(facts: RunFacts | undefined, w: number, options: DagOptions): Line[] {
  if (facts === undefined) return [];
  const started = facts.startedAt === undefined ? "" : stampLabel(facts.startedAt, options.utcOffsetMin);
  const parts = [prefixed("started", started), prefixed("by", facts.user), prefixed("project", facts.project), prefixed("code", facts.digest), prefixed("job", facts.jobId)];
  const shown = parts.filter((part) => part !== "").map(dimPart);
  return shown.length === 0 ? [] : wrapParts(shown, w, sep());
}

/** What `.` then the verb does, named on the state row of a gate. */
export const GATE_HINT = ". approve or reject";

type AttentionRow = (attention: RunAttention, options: GlyphOptions) => Span[];

const ATTENTION: { readonly [K in RunAttention["kind"]]: AttentionRow } = {
  gate: (attention, options) => {
    const { step } = attention as Extract<RunAttention, { kind: "gate" }>;
    return [span(`${stateGlyph("needsYou", options)} `, "needsYou"), span(`waiting for your approval at ${step}`, "bold"), span(`${SEP}${GATE_HINT}`, "dim")];
  },
  failed: (attention, options) => {
    const { step, error } = attention as Extract<RunAttention, { kind: "failed" }>;
    const where = step === "" ? "failed" : `failed at ${step}`;
    return [span(`${stateGlyph("failed", options)} `, "failed"), span(error === "" ? where : `${where}: ${error}`, "failed")];
  },
  stopping: (_attention, options) => [span(`${stateGlyph("stopped", options)} `, "stopped"), span("stop requested: waiting for the run to end", "stopped")],
};

/** The state row under the head, when the run needs the user or failed. */
function attentionLines(attention: RunAttention | undefined, w: number, options: GlyphOptions): Line[] {
  return attention === undefined ? [] : wrapLine(ATTENTION[attention.kind](attention, options), w);
}

/** The order the bucket counts of the summary are written in. */
const COUNT_ORDER: readonly DagStepView["state"][] = ["done", "running", "needsYou", "failed", "waiting", "blocked", "stopped"];

/** `✓ 2 ⠋ 1 ◦ 2`: one glyph and count per state present, each in its
 * state's colour. */
function bucketSpans(model: Pick<DagModel, "steps">, options: GlyphOptions): Span[] {
  const counted = COUNT_ORDER.map((state) => [state, model.steps.filter((step) => step.state === state).length] as const).filter(([, n]) => n > 0);
  return counted.flatMap(([state, n], index) => [span(`${index === 0 ? "" : " "}${stateGlyph(state, options)} ${n}`, state)]);
}

/** `5 steps`, or `7 steps, 3 reported` when the record's own total is
 * larger than the steps it lists (a run without a definition lists only the
 * steps that started: WJ-09, a 7-step run must not read as 3). */
export function stepCountText(model: Pick<DagModel, "steps" | "facts">): string {
  const listed = model.steps.length;
  const total = Math.max(listed, model.facts?.total ?? 0);
  const noun = total === 1 ? "step" : "steps";
  return total > listed ? `${total} ${noun}, ${listed} reported` : `${total} ${noun}`;
}

/** The count line: steps, buckets, the server's percent, serving, `linear`. */
function countLines(model: DagModel, w: number, options: GlyphOptions): Line[] {
  const percent = model.facts?.percent === undefined ? "" : `${model.facts.percent}%`;
  const linear = model.linear && model.steps.length > 1 && model.topology === "definition" ? "linear" : "";
  const parts = [dimPart(stepCountText(model)), bucketSpans(model, options), dimPart(percent), dimPart(model.serving?.summary ?? ""), dimPart(linear)];
  return wrapParts(parts, w, sep());
}

/** `renderDag` places boxes by UTF-16 length: a label that paints in another
 * number of columns (a CJK name, an emoji) would draw arrows beside their
 * boxes and lines wider than `w` (review 2026-11-27). */
function measuredByLength(label: string): boolean {
  return displayWidth(label) === label.length;
}

/** The box drawing at the first label budget that fits; [] when none does,
 * or when a label is not one column per UTF-16 unit. */
function drawingLines(model: DagModel, w: number, options: GlyphOptions): Line[] {
  const steps = model.steps.map((s) => ({ name: s.name, depends_on: [...s.dependsOn] }));
  const labelFor = (name: string): string => {
    const step = model.steps.find((s) => s.name === name);
    return step ? stepGlyph(step, options) + " " + name : name;
  };
  if (!model.steps.every((s) => measuredByLength(labelFor(s.name)))) return [];
  for (const budget of LABEL_BUDGETS) {
    const drawing = renderDag(steps, { maxWidth: w, labelMax: budget, labelFor });
    if (!drawing.fits) continue;
    return [
      { spans: [] },
      ...drawing.lines.map((text) => {
        const trimmed = text.trimEnd();
        // 2026-12-25: boxes, lines and arrows too, not the state glyphs alone.
        return { spans: trimmed === "" ? [] : [span(options.ascii ? asciiText(trimmed) : trimmed)] };
      }),
    ];
  }
  return [];
}

/** Between a step and its serve badge. */
export const SERVE_MARK = " ⇢ ";
/** The words of a status the user must read as a sentence. */
const STATUS_WORDS: Readonly<Record<string, string>> = { waiting_approval: "waiting for approval" };
/** The words that say nothing the glyph does not: a finished step's, and a
 * step that has not started. */
const QUIET_WORDS: ReadonlySet<string> = new Set(["pending", ""]);

/** The status word of a step as the list shows it; "" when the glyph says it
 * all (a finished step, a step that has not started). */
export function statusWord(step: Pick<DagStepView, "state" | "status">): string {
  const word = (step.status ?? "").toLowerCase();
  if (step.state === "done" || QUIET_WORDS.has(word)) return "";
  return Object.hasOwn(STATUS_WORDS, word) ? (STATUS_WORDS[word] as string) : plainStatus(word);
}

/** The style of a serving state: a ready endpoint is coloured as running,
 * but its glyph never spins. */
function serveStyle(state: DagServe["state"]): Style {
  return state === "runningStatic" ? "running" : state;
}

/** A serve badge or an endpoint row: its glyph (the ASCII set when asked;
 * never the spinner), then its words. */
function serveSpans(serve: DagServe, options: GlyphOptions): Span[] {
  return [span(servingGlyph(serve.state, options.ascii === true), serveStyle(serve.state)), span(" " + serve.text)];
}

/** The name cell of a step: its glyph, its name, what it depends on. */
function nameSpans(step: DagStepView, options: GlyphOptions): Span[] {
  const deps = step.dependsOn.length > 0 ? [span(" ← " + step.dependsOn.join(", "), "dim")] : [];
  return [span(stepGlyph(step, options), step.state), span(" " + step.name), ...deps];
}

/** How long a step took by the record's clock, or has run so far (only
 * while it runs or waits at a gate, and only with a clock to count by). */
function stepTime(step: DagStepView, options: DagOptions): string {
  if (step.seconds !== undefined) return elapsedLabel(step.seconds * 1000);
  const open = step.state === "running" || step.state === "needsYou";
  if (!open || step.startedAt === undefined || options.now === undefined) return "";
  return options.now >= step.startedAt ? elapsedLabel(options.now - step.startedAt) : "";
}

/** `running · 40s · job 4713`: the status word, the time and the run detail. */
function detailText(step: DagStepView, options: DagOptions): string {
  return [statusWord(step), stepTime(step, options), step.detail ?? ""].filter((part) => part !== "").join(SEP);
}

/** The error of a step on rows of its own, `indent` columns in, wrapped. */
function errorLines(step: DagStepView, w: number, indent: number): Line[] {
  if (!step.error) return [];
  return wrapLine([pad(indent), span(step.error.replace(/\s+/gu, " ").trim(), "failed")], w, indent);
}

/** A step under `WIDE_FROM` columns: its name row, then its detail, its
 * serve badge and its error on rows of their own, `DETAIL_INDENT` in. */
function narrowStep(step: DagStepView, w: number, options: DagOptions): Line[] {
  const detail = detailText(step, options);
  const style: Style = step.state === "failed" ? "failed" : "dim";
  return [
    ...wrapLine(nameSpans(step, options), w),
    ...(detail === "" ? [] : wrapLine([pad(DETAIL_INDENT), span(detail, style)], w, DETAIL_INDENT)),
    ...(step.serve ? wrapLine([pad(DETAIL_INDENT), span(SERVE_MARK.trimStart(), "dim"), ...serveSpans(step.serve, options)], w, DETAIL_INDENT) : []),
    ...errorLines(step, w, DETAIL_INDENT),
  ];
}

/** A step from `WIDE_FROM` columns: the detail beside the name, in one
 * column for every step; the error under it, in that column. */
function wideStep(step: DagStepView, w: number, column: number, options: DagOptions): Line[] {
  const name = nameSpans(step, options);
  const detail = detailText(step, options);
  const serve = step.serve ? [span(detail === "" ? SERVE_MARK.trimStart() : SERVE_MARK, "dim"), ...serveSpans(step.serve, options)] : [];
  const tail = [...(detail === "" ? [] : [span(detail, step.state === "failed" ? "failed" : "dim")]), ...serve];
  const gap = Math.max(2, column - spansWidth(name));
  const row = tail.length === 0 ? name : [...name, pad(gap), ...tail];
  return [...wrapLine(row, w, column), ...errorLines(step, w, column)];
}

/** The column the details of the wide list start in: past the widest name
 * cell, never beyond `NAME_COLUMN_MAX`. */
function detailColumn(steps: readonly DagStepView[], options: GlyphOptions): number {
  const widest = Math.max(0, ...steps.map((step) => spansWidth(nameSpans(step, options))));
  return Math.min(NAME_COLUMN_MAX, widest + 2);
}

interface StepRows {
  lines: Line[];
  /** The index in `lines` of the step to keep on screen. */
  anchor?: number;
}

/** The state a live run keeps on screen: its running step, else the step
 * that waits for the user. */
function anchorStep(steps: readonly DagStepView[]): DagStepView | undefined {
  return steps.find((step) => step.state === "running") ?? steps.find((step) => step.state === "needsYou");
}

function stepRows(model: DagModel, w: number, options: DagOptions): StepRows {
  const column = detailColumn(model.steps, options);
  const follow = anchorStep(model.steps);
  const out: StepRows = { lines: [] };
  for (const step of model.steps) {
    if (step === follow) out.anchor = out.lines.length;
    out.lines.push(...(w >= WIDE_FROM ? wideStep(step, w, column, options) : narrowStep(step, w, options)));
  }
  return out;
}

/** A wrapped endpoint row continues under its words, past the glyph. */
const SERVE_HANG = 3;
/** The serving section (ADR-123 slice 5e): an empty line, `serving` (and
 * `(as of run end)`), one row per endpoint; or the one notice line. */
function servingLines(serving: DagServing | undefined, w: number, options: GlyphOptions): Line[] {
  if (!serving) return [];
  if (serving.note) return [{ spans: [] }, ...wrapLine([span(serving.note, "dim")], w)];
  if (serving.rows.length === 0) return [];
  const head = serving.asOfRunEnd ? "serving (as of run end)" : "serving";
  return [
    { spans: [] },
    { spans: truncateSpans([span(head, "dim")], w) },
    ...serving.rows.flatMap((row) => wrapLine([span(" "), ...serveSpans(row, options)], w, SERVE_HANG)),
  ];
}

/** What the record lists as produced, and where to read it. */
function outputLines(outputs: number | undefined, w: number): Line[] {
  if (outputs === undefined) return [];
  const noun = outputs === 1 ? "artifact" : "artifacts";
  return [{ spans: [] }, ...wrapParts([dimPart(`results: ${outputs} ${noun}`), dimPart(". results shows them")], w, sep())];
}

/** The chunk family follows the classic overlay's wording and twelve-row bound. */
function chunkLines(chunks: readonly WorkflowChunk[] | undefined, w: number): Line[] {
  if (chunks === undefined || chunks.length === 0) return [];
  const rows = chunks.slice(0, MAX_CHUNK_ROWS).map((chunk) => {
    const job = ` · job ${chunk.durable_job_id}`;
    const manifest = chunk.input_manifest_digest ? ` · manifest ${chunk.input_manifest_digest}` : "";
    return wrapLine([span(`  #${chunk.index} · ${chunk.execution_id} · ${chunk.status} · ${chunk.items} item(s)${job}${manifest}`)], w, 2);
  });
  const more = chunks.length > MAX_CHUNK_ROWS
    ? wrapLine([span(`  … ${chunks.length - MAX_CHUNK_ROWS} more chunk(s)`, "dim")], w, 2)
    : [];
  return after([{ spans: [span("chunks (child runs)", "heading")] }, ...rows.flat(), ...more]);
}

function noteLines(note: string | undefined, w: number): Line[] {
  return note ? wrapLine([span(note, "dim")], w) : [];
}

/** A section after an empty line; nothing when the section is empty. */
function after(lines: readonly Line[]): Line[] {
  return lines.length === 0 ? [] : [{ spans: [] }, ...lines];
}

/**
 * `model` as display lines `width` columns wide (`w = Math.max(1, Math.floor(width))`),
 * and the row a live run keeps on screen. In order:
 *
 * 1. **Head** (`wrapParts`: a row breaks between two `·` parts, never
 *    inside one): the name (`model.label`, else the workflow, else the run
 *    id; bold), the status (its state's colour), the elapsed time (start to
 *    end, or to `options.now` while live), the run id (`shortRunId`).
 * 2. **Facts**, dim, when the record has any: `started <date time>`,
 *    `by <user>`, `project <id>`, `code <digest>`, `job <id>`.
 * 3. **State row**, when `model.attention`: a gate that waits (and the key
 *    that answers it), the failed step and the error's first line, or a
 *    stop on its way.
 * 4. **Count**: `5 steps` (`stepCountText`), one glyph and count per state
 *    present, the server's percent, `serving 1/2 ready`, `linear` (a
 *    definition that declares no dependency).
 * 5. **Note** (WJ-21): why the graph is the record's order, when no
 *    definition was read.
 * 6. **No steps:** `NO_STEPS`; done.
 * 7. **Drawing:** as before 2026-12-24 (the first of `LABEL_BUDGETS` that
 *    fits; none for a label that is not one column per UTF-16 unit).
 * 8. **Steps:** under `WIDE_FROM` columns a name row (`glyph name ← deps`)
 *    and, `DETAIL_INDENT` in, a row for the status word and run detail, one
 *    for the serve badge, and the error wrapped in the `failed` style; from
 *    `WIDE_FROM` the detail and the badge are beside the name, in one
 *    column for all steps, and the error is under them in that column.
 * 9. **Results** (the record's artifact count), **serving**, **cost**, each
 *    after an empty line.
 */
export function dagBody(model: DagModel, width: number, options: DagOptions = {}): DagBody {
  const w = Math.max(1, Math.floor(width));
  const top = [...headLines(model, w, options), ...factLines(model.facts, w, options), ...attentionLines(model.attention, w, options), ...countLines(model, w, options), ...noteLines(model.note, w)];
  const chunks = chunkLines(model.chunks, w);
  if (model.steps.length === 0) return { lines: [...top, ...chunks, { spans: [span(NO_STEPS, "dim")] }] };
  const drawing = drawingLines(model, w, options);
  const before = [...top, ...drawing, ...chunks, { spans: [] }];
  const steps = stepRows(model, w, options);
  const cost = model.cost ? after(wrapLine([span(model.cost, "dim")], w)) : [];
  const lines = [...before, ...steps.lines, ...outputLines(model.outputs, w), ...servingLines(model.serving, w, options), ...cost];
  if (steps.anchor === undefined) return { lines };
  const drawn = drawing.length === 0 ? {} : { drawnTo: top.length + drawing.length - 1 };
  return { lines, anchor: before.length + steps.anchor, ...drawn };
}

/** The lines of `dagBody`. */
export function dagLines(model: DagModel, width: number, options: DagOptions = {}): Line[] {
  return dagBody(model, width, options).lines;
}
