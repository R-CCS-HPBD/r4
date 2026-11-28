/**
 * The body of the DAG viewer (lane UX-S6b, task ux-s6b-04): the run's
 * layered box-and-arrow drawing when it fits, then the step list. One glyph
 * table for the graph and the list (plan section 2.4, wide mockup): both
 * take the glyph of a step from `stepGlyph`, which is the core's
 * `stateGlyph` (the table every client shares). Pure.
 */

import { type GlyphOptions, type Line, SEP, span, stateGlyph, truncateSpans } from "../../../../r4-console-core/src/render/index";
import { displayWidth } from "../../../../r4-console-core/src/lib/markdown-wrap";
import { renderDag } from "../../lib/dag-layout";
import type { DagModel, DagStepView } from "./types";

/** Label budgets tried in turn until the drawing fits the width. */
export const LABEL_BUDGETS: readonly number[] = [28, 18, 12];
/** The body of a run that reported no step. */
export const NO_STEPS = "no steps reported yet";

/** The glyph of a step: `stateGlyph(step.state, options)`. */
export function stepGlyph(step: Pick<DagStepView, "state">, options: GlyphOptions = {}): string {
  return stateGlyph(step.state, options);
}

/** The summary line: the run's name, its status, the step count, `linear`. */
function summaryLine(model: DagModel, w: number): Line {
  const status = model.status !== "" ? [span(SEP + model.status, "dim")] : [];
  const linear = model.linear && model.steps.length > 1 ? [span(SEP + "linear", "dim")] : [];
  return {
    spans: truncateSpans(
      [span(model.workflow || model.runId, "bold"), ...status, span(SEP + model.steps.length + " steps", "dim"), ...linear],
      w,
    ),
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

/** One row of the step list: the glyph, the name, the dependencies. */
function stepLine(step: DagStepView, w: number, options: GlyphOptions): Line {
  const deps = step.dependsOn.length > 0 ? [span(" ← " + step.dependsOn.join(", "), "dim")] : [];
  return {
    spans: truncateSpans([span(stepGlyph(step, options), step.state), span(" " + step.name), ...deps], w),
  };
}

/**
 * `model` as display lines `width` columns wide (`w = Math.max(1, Math.floor(width))`).
 *
 * 1. **Summary**, always the first line:
 *    `truncateSpans([span(model.workflow || model.runId, "bold"), ...status, span(SEP + n + " steps", "dim"), ...linear], w)`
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
 *    when the step has dependencies, else `[]`.
 */
export function dagLines(model: DagModel, width: number, options: GlyphOptions = {}): Line[] {
  const w = Math.max(1, Math.floor(width));
  const lines: Line[] = [summaryLine(model, w)];
  if (model.steps.length === 0) return [...lines, { spans: [span(NO_STEPS, "dim")] }];
  return [
    ...lines,
    ...drawingLines(model, w, options),
    { spans: [] },
    ...model.steps.map((step) => stepLine(step, w, options)),
  ];
}
