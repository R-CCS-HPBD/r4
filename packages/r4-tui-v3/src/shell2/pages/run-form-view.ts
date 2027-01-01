/**
 * The "run workflow" form on screen: its keys as a pure reducer and its
 * rows (task ux-s6a-06). Pure; nothing reads a clock, the keyboard or the
 * bridge.
 *
 * ## Keys (`applyFormKey(form, chord)`)
 *
 * A chord is a name of `composer/keys.ts` `chordOf` (`up`, `tab`,
 * `shift+tab`, `backspace`, `ctrl+u`, `enter`, `escape`, `space`, or one
 * typed character). A key that changes nothing returns the same `form`
 * object and no effect. A changed form is a new object whose `fields` is a
 * new array (the old form is never mutated).
 *
 * Typed text: a chord of exactly one code point that is not a control
 * character (code point 0x20 or above, and not 0x7f); the chord `space` is
 * " ". "The field" is `form.fields[form.selected]`.
 *
 * | Chord | Result |
 * |---|---|
 * | `down`, `tab` | `selected + 1`, at most `fields.length - 1` |
 * | `up`, `shift+tab` | `selected - 1`, at least 0 |
 * | typed text | added at the end of the field's `value` unless it already has `FORM_TEXT_MAX` code points; a field that still holds its default (its name is not in `form.touched`) has the default replaced; `error` becomes "" |
 * | `backspace` | the last code point of the value removed (never half a surrogate pair); `error` ""; on an empty value: nothing |
 * | `ctrl+u` | the value becomes ""; `error` ""; on an empty value: nothing |
 * | `enter` | effect `{ kind: "review" }`, form unchanged: the controller checks the values and sets `stage: "review"` |
 * | `escape` | effect `{ kind: "close" }`, form unchanged |
 * | any other chord | nothing |
 *
 * With no fields every key but `enter` and `escape` changes nothing.
 *
 * An edit adds the field's name to `form.touched` and drops `restored`.
 *
 * In the review stage (`form.stage === "review"`, `run-review.ts`; UX
 * review 2026-12-30, rubric-05): `enter` gives the effect
 * `{ kind: "submit" }`; `escape` gives the form without `stage` (back to
 * the fields, nothing closed); on a page too short for the whole review
 * `up`, `down`, `pageup` and `pagedown` scroll it (`applyFormKey`'s third
 * argument is the page's size; 2026-12-31); every other key changes nothing.
 *
 * ## Rows (`formLines(form, width, height)`)
 *
 * `height` 0 or less gives []. `width` below `FORM_MIN_WIDTH` is drawn as
 * `FORM_MIN_WIDTH`. Every text from the form is drawn as `safeText(text)`
 * (the core's, one line). Every row is cut to the width with
 * `truncateSpans`; region "thread". The body, in order:
 *
 * 1. ` ▶ ` (style `bold`) then the workflow (style `bold`), then, when
 *    `version` is not "", ` @<version>` (style `dim`).
 * 2. When `description` is not "": two spans, ` ` (no style) then the
 *    description (style `dim`).
 * 3. One blank row (`spans: []`).
 * 4. One row per field (`formFieldLine`), or, with no fields, the row
 *    ` this workflow takes no parameters` (style `dim`).
 * 5. When the selected field's `description` is not "": one blank row,
 *    then a row of two spans, ` ` (no style) and that description (style
 *    `dim`).
 * 6. When `error` is not "": ` ✗ ` then the error, one span of style
 *    `failed` (` ✗ <error>`).
 *
 * A body shorter than `height` is padded below with blank rows. A longer
 * body is a window of `height` rows starting at
 * `min(body.length - height, max(0, selectedLine - floor(height / 2)))`,
 * where `selectedLine` is the body index of the selected field's row (0
 * with no fields). When the body does not fit and has the error row, the
 * window is taken of the rest in `height - 1` rows and the error row is
 * the last row (review UX-S6a-rv: a refusal of a tall form was cut off).
 *
 * ## `formFieldLine(field, opts)`
 *
 * 1. one blank; 2. `MARK.focus` (style `bold`) when selected, else one
 * blank; 3. one blank; 4. the label: the name, then `*` when required,
 * cut to `labelWidth` with `truncateSpans`, style `bold` when selected,
 * else no style; 5. `pad(labelWidth - <cut label width> + 2)`; 6. the
 * value (`safeText`) with no style, or, when the value is "", the type
 * name in angle brackets (`<integer>`), style `dim`. A value wider than
 * the room left in the row shows its end (`fitTail`): typing happens
 * there. Cut to `opts.width`.
 *
 * `formLabelWidth(fields, width)`: the widest label (name plus `*` when
 * required, `displayWidth`), not below `LABEL_MIN`, not above
 * `min(LABEL_MAX, floor(width / 3))`; when the limits cross `LABEL_MIN`
 * wins; no fields: `LABEL_MIN`.
 */

import { safeText } from "../../../../r4-console-core/src/render/index";
import { failedMark } from "../settings/active";
import { KEY, escKey } from "../keys-vocab";
import { fitTail } from "./picker-render";
import { REVIEW_PROMPT, reviewLines, reviewScroll } from "./run-review";
import { MARK, SEP, displayWidth, pad, span, spansWidth, truncateSpans, type Row, type Span } from "../sessions/render-kit";
import { FORM_TEXT_MAX, type FormKeyResult, type RunField, type RunForm } from "./types";

export const FORM_MIN_WIDTH = 20;
export const LABEL_MIN = 6;
export const LABEL_MAX = 24;

export interface FieldLineOptions {
  selected: boolean;
  width: number;
  labelWidth: number;
}

/** The keys the page footer names while the form is open (`keys-vocab.ts`):
 * `esc back` to the list the form was chosen from, `esc close` when
 * `/run <name>` opened it alone. */
export function formFooterKeys(depth = 1, stage?: RunForm["stage"]): string[] {
  // In the review Esc goes back to the fields, whatever is under the form.
  if (stage === "review") return [KEY.start, KEY.back];
  // A narrow footer drops its keys from the front (`pane.ts`), so Tab is
  // first: at 40 columns `enter review`, the way to the start, was the
  // key that went (2026-12-31).
  return [KEY.nextField, KEY.review, escKey({ depth })];
}

export const FORM_RESTORED = `your earlier values are back${SEP}^U clears a field`;
export const FORM_REPLACES = "type to replace the default";
export const FORM_EDIT = "type to edit";

function isTouched(form: RunForm, field: RunField): boolean {
  return form.touched?.includes(field.name) ?? false;
}

/** The field holds a default nobody edited: typing replaces it. */
function holdsDefault(form: RunForm, field: RunField | undefined): boolean {
  return field !== undefined && field.value !== "" && !isTouched(form, field);
}

function editWords(form: RunForm): string {
  if (form.restored === true) return FORM_RESTORED;
  return holdsDefault(form, form.fields[form.selected]) ? FORM_REPLACES : FORM_EDIT;
}

/** The words of the prompt row under the form: which field has the typing. */
export function formPromptText(form: RunForm): string {
  const count = form.fields.length;
  if (form.stage === "review") return REVIEW_PROMPT;
  if (count === 0) return "no parameters";
  return `${editWords(form)}${SEP}field ${Math.min(count, form.selected + 1)} of ${count}`;
}

const MOVE_DELTAS: Readonly<Record<string, number>> = { down: 1, tab: 1, up: -1, "shift+tab": -1 };

function typedText(chord: string): string | null {
  if (chord === "space") return " ";
  const points = [...chord];
  if (points.length !== 1) return null;
  const code = points[0]?.codePointAt(0) ?? 0;
  return code < 0x20 || code === 0x7f ? null : chord;
}

function moveSelection(form: RunForm, delta: number): FormKeyResult {
  if (form.fields.length === 0) return { form };
  const selected = Math.min(form.fields.length - 1, Math.max(0, form.selected + delta));
  return selected === form.selected ? { form } : { form: { ...form, selected } };
}

function editField(form: RunForm, value: string): FormKeyResult {
  const name = form.fields[form.selected]?.name ?? "";
  const fields = form.fields.map((field, index) => (index === form.selected ? { ...field, value } : field));
  const { restored: _restored, ...rest } = form;
  return { form: { ...rest, fields, error: "", touched: [...new Set([...(form.touched ?? []), name])] } };
}

function editForm(form: RunForm, chord: string): FormKeyResult {
  const field = form.fields[form.selected];
  if (field === undefined) return { form };
  if (chord === "backspace") {
    const points = [...field.value];
    return points.length === 0 ? { form } : editField(form, points.slice(0, -1).join(""));
  }
  if (chord === "ctrl+u") return field.value === "" ? { form } : editField(form, "");
  const text = typedText(chord);
  if (text === null) return { form };
  // A default nobody edited is replaced, not added to (`1` then `2` was `12`).
  const had = holdsDefault(form, field) ? "" : field.value;
  return [...had].length >= FORM_TEXT_MAX ? { form } : editField(form, had + text);
}

/** The page the form was last drawn on: the review scrolls by it. */
export interface FormPageSize {
  width: number;
  height: number;
}

/** The review stage: Enter starts, Esc is back at the fields; on a page too
 * short for every value the arrows and the page keys scroll (2026-12-31). */
function reviewKey(form: RunForm, chord: string, size: FormPageSize | undefined): FormKeyResult {
  if (chord === "enter") return { form, effect: { kind: "submit" } };
  if (chord !== "escape") return { form: reviewScrolled(form, chord, size) };
  const { stage: _stage, reviewTop: _top, ...fields } = form;
  return { form: fields };
}

function reviewScrolled(form: RunForm, chord: string, size: FormPageSize | undefined): RunForm {
  if (size === undefined) return form;
  const top = reviewScroll(form, chord, Math.max(FORM_MIN_WIDTH, size.width), size.height);
  return top === undefined || top === (form.reviewTop ?? 0) ? form : { ...form, reviewTop: top };
}

export function applyFormKey(form: RunForm, chord: string, size?: FormPageSize): FormKeyResult {
  if (form.stage === "review") return reviewKey(form, chord, size);
  if (chord === "enter") return { form, effect: { kind: "review" } };
  if (chord === "escape") return { form, effect: { kind: "close" } };
  const delta = Object.hasOwn(MOVE_DELTAS, chord) ? MOVE_DELTAS[chord] : undefined;
  return delta === undefined ? editForm(form, chord) : moveSelection(form, delta);
}

function fieldLabel(field: RunField): string {
  return safeText(field.name) + (field.required ? "*" : "");
}

export function formLabelWidth(fields: readonly RunField[], width: number): number {
  if (fields.length === 0) return LABEL_MIN;
  const widest = Math.max(...fields.map((field) => displayWidth(fieldLabel(field))));
  const upper = Math.min(LABEL_MAX, Math.floor(width / 3));
  return Math.max(LABEL_MIN, Math.min(widest, upper));
}

export function formFieldLine(field: RunField, opts: FieldLineOptions): Row {
  const label = truncateSpans([span(fieldLabel(field), opts.selected ? "bold" : undefined)], opts.labelWidth);
  const room = opts.width - 3 - opts.labelWidth - 2;
  const value = field.value === "" ? span(`<${safeText(field.type)}>`, "dim") : span(fitTail(safeText(field.value), room));
  const spans: Span[] = [
    pad(1),
    opts.selected ? span(MARK.focus, "bold") : pad(1),
    pad(1),
    ...label,
    pad(opts.labelWidth - spansWidth(label) + 2),
    value,
  ];
  return { region: "thread", spans: truncateSpans(spans, opts.width) };
}

function blankRow(): Row {
  return { region: "thread", spans: [] };
}

function textRow(text: string, style?: "bold" | "dim" | "failed"): Row {
  return { region: "thread", spans: [span(safeText(text), style)] };
}

function descriptionRow(text: string): Row {
  return { region: "thread", spans: [pad(1), span(safeText(text), "dim")] };
}

function headRow(form: RunForm): Row {
  const spans = [span(" ▶ ", "bold"), span(safeText(form.workflow), "bold")];
  if (form.version !== "") spans.push(span(` @${safeText(form.version)}`, "dim"));
  return { region: "thread", spans };
}

interface FormBody {
  lines: Row[];
  selectedLine: number;
}

function buildBody(form: RunForm, width: number): FormBody {
  const lines = [headRow(form)];
  if (form.description !== "") lines.push(descriptionRow(form.description));
  // 2026-12-24 (audit WJ-05): the project the run is started under.
  if (form.project) lines.push(textRow(` project ${safeText(form.project)}`, "dim"));
  lines.push(blankRow());
  const selectedLine = lines.length + form.selected;
  const labelWidth = formLabelWidth(form.fields, width);
  if (form.fields.length === 0) lines.push(textRow(" this workflow takes no parameters", "dim"));
  for (const [index, field] of form.fields.entries()) {
    lines.push(formFieldLine(field, { selected: index === form.selected, width, labelWidth }));
  }
  const selected = form.fields[form.selected];
  if (selected !== undefined && selected.description !== "") {
    lines.push(blankRow(), descriptionRow(selected.description));
  }
  return { lines, selectedLine: form.fields.length === 0 ? 0 : selectedLine };
}

function windowBody(body: FormBody, height: number): Row[] {
  if (body.lines.length <= height) {
    const blanks = Array.from({ length: height - body.lines.length }, blankRow);
    return [...body.lines, ...blanks];
  }
  const start = Math.min(body.lines.length - height, Math.max(0, body.selectedLine - Math.floor(height / 2)));
  return body.lines.slice(start, start + height);
}

/** The body and the error row: the error row stays the last row on screen
 * when the two do not fit. */
function windowWithError(body: FormBody, error: readonly Row[], height: number): Row[] {
  if (body.lines.length + error.length <= height) return windowBody({ ...body, lines: [...body.lines, ...error] }, height);
  return [...windowBody(body, height - error.length), ...error];
}

export function formLines(form: RunForm, width: number, height: number): Row[] {
  if (height <= 0) return [];
  const room = Math.max(FORM_MIN_WIDTH, width);
  if (form.stage === "review") return reviewLines(form, room, height);
  const body = buildBody(form, room);
  const error = form.error === "" ? [] : [textRow(` ${failedMark()} ${form.error}`, "failed")];
  return windowWithError(body, error, height).map((row) => ({ ...row, spans: truncateSpans(row.spans, room) }));
}
