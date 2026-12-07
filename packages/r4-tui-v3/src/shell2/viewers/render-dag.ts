/**
 * The body of the DAG viewer (lane UX-S6b, task ux-s6b-04): the run's
 * layered box-and-arrow drawing when it fits, then the step list. One glyph
 * table for the graph and the list (plan section 2.4, wide mockup): both
 * take the glyph of a step from `stepGlyph`, which is the core's
 * `stateGlyph` (the table every client shares). Pure.
 */

import { type GlyphOptions, type Line, SEP, type Span, type Style, span, stateGlyph, truncateSpans } from "../../../../r4-console-core/src/render/index";
import { displayWidth } from "../../../../r4-console-core/src/lib/markdown-wrap";
import { renderDag } from "../../lib/dag-layout";
import { glyph as servingGlyph } from "../../lib/workflow-serving";
import type { DagModel, DagServe, DagServing, DagStepView } from "./types";

/** Label budgets tried in turn until the drawing fits the width. */
export const LABEL_BUDGETS: readonly number[] = [28, 18, 12];
/** The body of a run that reported no step. */
export const NO_STEPS = "no steps reported yet";

/** The glyph of a step: `stateGlyph(step.state, options)`. */
export function stepGlyph(step: Pick<DagStepView, "state">, options: GlyphOptions = {}): string {
  return stateGlyph(step.state, options);
}

/** The order the bucket counts of the summary are written in. */
const COUNT_ORDER: readonly DagStepView["state"][] = ["done", "running", "needsYou", "failed", "waiting", "blocked", "stopped"];

/** `graph (4 steps · ✔ 3 ◐ 1)`: the step count and one glyph and count per
 * state present (the classic overlay's bucket header, D7); `0 steps` alone. */
export function graphCount(model: Pick<DagModel, "steps">, options: GlyphOptions = {}): string {
  const n = model.steps.length;
  if (n === 0) return "0 steps";
  const counts = COUNT_ORDER.map((state) => [state, model.steps.filter((step) => step.state === state).length] as const)
    .filter(([, count]) => count > 0)
    .map(([state, count]) => `${stateGlyph(state, options)} ${count}`);
  return `graph (${n} steps${SEP}${counts.join(" ")})`;
}

/** The summary line: the run's name (its pinned version and digest when
 * known), its status, the graph count, `linear`. */
function summaryLine(model: DagModel, w: number, options: GlyphOptions): Line {
  const status = model.status !== "" ? [span(SEP + model.status, "dim")] : [];
  const linear = model.linear && model.steps.length > 1 ? [span(SEP + "linear", "dim")] : [];
  const serving = model.serving?.summary ? [span(SEP + model.serving.summary, "dim")] : [];
  const name = model.label ?? (model.workflow || model.runId);
  return {
    spans: truncateSpans([span(name, "bold"), ...status, span(SEP + graphCount(model, options), "dim"), ...serving, ...linear], w),
  };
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
        return { spans: trimmed === "" ? [] : [span(trimmed)] };
      }),
    ];
  }
  return [];
}

/** One row of the step list: the glyph, the name, the dependencies, then
 * the run detail (D7: elapsed, GPU, Slurm job, error). */
function stepLine(step: DagStepView, w: number, options: GlyphOptions): Line {
  const deps = step.dependsOn.length > 0 ? [span(" ← " + step.dependsOn.join(", "), "dim")] : [];
  const serve = step.serve ? [span(SERVE_MARK, "dim"), ...serveSpans(step.serve, options)] : [];
  const detail = step.detail ? [span(SEP + step.detail, step.state === "failed" ? "failed" : "dim")] : [];
  return {
    spans: truncateSpans([span(stepGlyph(step, options), step.state), span(" " + step.name), ...deps, ...serve, ...detail], w),
  };
}

/** Between a step and its serve badge. */
export const SERVE_MARK = " ⇢ ";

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

/** The serving section (ADR-123 slice 5e): an empty line, `serving` (and
 * `(as of run end)`), one row per endpoint; or the one notice line. */
function servingLines(serving: DagServing | undefined, w: number, options: GlyphOptions): Line[] {
  if (!serving) return [];
  if (serving.note) return [{ spans: [] }, { spans: truncateSpans([span(serving.note, "dim")], w) }];
  if (serving.rows.length === 0) return [];
  const head = serving.asOfRunEnd ? "serving (as of run end)" : "serving";
  return [
    { spans: [] },
    { spans: truncateSpans([span(head, "dim")], w) },
    ...serving.rows.map((row) => ({ spans: truncateSpans([span(" "), ...serveSpans(row, options)], w) })),
  ];
}

/**
 * `model` as display lines `width` columns wide (`w = Math.max(1, Math.floor(width))`).
 *
 * 1. **Summary**, always the first line:
 *    `truncateSpans([span(model.label ?? (model.workflow || model.runId), "bold"), ...status, span(SEP + graphCount(model), "dim"), ...linear], w)`
 *    (`graph (4 steps · ✔ 3 ◐ 1)`, or `0 steps`; 2026-12-04, D7)
 *    where `status` is `[span(SEP + model.status, "dim")]` when
 *    `model.status !== ""` else `[]`, `n` is `model.steps.length`, and
 *    `linear` is `[span(SEP + "linear", "dim")]` when `model.linear` and
 *    `n > 1`, else `[]`.
 * 2. **No steps:** then only `{ spans: [span(NO_STEPS, "dim")] }`; done.
 * 3. **Drawing:** for each budget of `LABEL_BUDGETS` in order,
 *    `renderDag(steps, { maxWidth: w, labelMax: budget, labelFor })` where
 *    `steps` is `model.steps.map((s) => ({ name: s.name, depends_on: [...s.dependsOn] }))`
 *    and `labelFor(name)` is `stepGlyph(step, options) + " " + name` for the
 *    step of that name. The first drawing with `fits` is used: an empty line
 *    `{ spans: [] }`, then one line `{ spans: [span(text)] }` per drawing
 *    line (`{ spans: [] }` for a drawing line that is `""` after
 *    `trimEnd()`; else the line with its trailing blanks removed). No
 *    budget fits, or some `labelFor(name)` paints in a number of columns
 *    other than its `length` (a CJK name, an emoji): no drawing lines and
 *    no empty line.
 * 4. **List:** an empty line `{ spans: [] }`, then per step in model order:
 *    `truncateSpans([span(stepGlyph(step, options), step.state), span(" " + step.name), ...deps], w)`
 *    where `deps` is `[span(" ← " + step.dependsOn.join(", "), "dim")]`
 *    when the step has dependencies, else `[]`; then `[span(SEP + step.detail, ...)]`
 *    (style `failed` for a failed step, else `dim`) when the step has a detail.
 *    A step with a `serve` badge (2026-12-05, ADR-123 slice 5e) adds
 *    `SERVE_MARK`, the badge's glyph and its words after the dependencies.
 * 5. **Serving** (2026-12-05): when `model.serving` has a note, an empty
 *    line and the note; else, when it has rows, an empty line, `serving`
 *    (`serving (as of run end)`) and one row per endpoint. The summary ends
 *    with `SEP + serving.summary` (before `linear`) when that is not "".
 * 6. **Cost** (2026-12-04, D7): when `model.cost`, an empty line and the cost line, `dim`.
 */
export function dagLines(model: DagModel, width: number, options: GlyphOptions = {}): Line[] {
  const w = Math.max(1, Math.floor(width));
  const lines: Line[] = [summaryLine(model, w, options)];
  if (model.steps.length === 0) return [...lines, { spans: [span(NO_STEPS, "dim")] }];
  const cost = model.cost ? [{ spans: [] }, { spans: truncateSpans([span(model.cost, "dim")], w) }] : [];
  return [
    ...lines,
    ...drawingLines(model, w, options),
    { spans: [] },
    ...model.steps.map((step) => stepLine(step, w, options)),
    ...servingLines(model.serving, w, options),
    ...cost,
  ];
}
