/**
 * "Run workflow": the form of a workflow's parameters, and the
 * `workflow.run` parameters it gives (task ux-s6a-05). Pure; never throws.
 *
 * ## `formFromDescribe(reply, name, version)`: `workflow_describe` → RunForm
 *
 * `text(value)` is `oneLine(value)` (../sessions/entry.ts) for a string,
 * else "". A reply that is not a plain object is read as `{}`.
 *
 * - `workflow`: `text(reply.workflow_name)`, else (when "") `name`.
 * - `version`: `version` when it is not "", else `text(reply.version)`.
 * - `description`: `text(reply.description)`.
 * - `fields`: one per key of `reply.parameter_schema.properties` (a plain
 *   object; else no fields), in key order. `required` is true when the key
 *   is in the array `parameter_schema.required` (non-string entries are
 *   ignored). For the key's schema `s` (a plain object; else `{}`):
 *   - `type`: `s.type` when it is one of the `FieldType` names; when
 *     `s.type` is an array, its first entry that is a `FieldType` name
 *     other than "null"; else "string".
 *   - `description`: `text(s.description)`.
 *   - `value`: from `s.default`: a string as it is (not `oneLine`d); a
 *     number or a boolean `String(default)`; an array or a plain object
 *     `JSON.stringify(default)`; absent or null "".
 * - `selected` 0; `error` "".
 *
 * ## `coerceField(field)`: the typed value of one field
 *
 * The text is `field.value.trim()`. Result `{ ok: true, value }`,
 * `{ ok: true, value: undefined }` (leave the parameter out) or
 * `{ ok: false, error }`:
 *
 * - "" (after trim): `required` → error `<name> is required`; else
 *   `value: undefined`.
 * - `string`: the value UNtrimmed (`field.value`).
 * - `integer`: matches `/^[+-]?\d+$/` and `Number(text)` is a safe
 *   integer → that number; else error `<name> must be a whole number`.
 * - `number`: `Number(text)` is finite → it; else error
 *   `<name> must be a number`.
 * - `boolean`: lower-cased `true`, `yes`, `on`, `1` → true; `false`, `no`,
 *   `off`, `0` → false; else error `<name> must be true or false`.
 * - `array`: `JSON.parse(text)` gives an array → it; else (a parse error
 *   included) error `<name> must be a JSON array`.
 * - `object`: `JSON.parse(text)` gives a plain object (not null, not an
 *   array) → it; else error `<name> must be a JSON object`.
 *
 * ## `formParams(form)`
 *
 * `form.workflow` "" → `{ ok: false, error: "no workflow", field: 0 }`.
 * Else each field in order through `coerceField`; the first error gives
 * `{ ok: false, error, field: <its index> }`. Else `{ ok: true, params }`
 * with `params.workflow_name` = `form.workflow`, `params.version` =
 * `form.version` only when it is not "" (no `version` key otherwise), and
 * `params.parameters` an object of every field whose value is not
 * `undefined`, keyed by name, in field order.
 *
 * ## 2026-12-24 (lane runs; audit WJ-05, WJ-06, WJ-07)
 *
 * - `withProject(form, project)`: the session's project; `formParams` sends
 *   it as `project_id` (the form sent none, and the client fell back to the
 *   configured project, which can differ from the session's).
 * - `withDefinition(form, detail)`: the parameters the registered package
 *   reads beyond its schema (`workflowRunSpec`: templates, built-ins,
 *   `config.get("x")` in step code) become fields after the schema's, with
 *   their default (which also gives the type of one no schema types) and
 *   whether a run needs them; a workflow that reads
 *   `input_files` gets the field `input files`. A name the form already has
 *   is left as it is. Applying it twice adds nothing.
 * - The `input files` field (`role: "inputFiles"`) is not a parameter: its
 *   words, split at commas and blanks, are `params.input_files`; empty, the
 *   key is absent.
 */

import type { WorkflowDefinitionDetail } from "../../lib/workflow-def-types";
import { type WorkflowParam, workflowRunSpec } from "../../lib/workflow-params";
import { oneLine } from "../sessions/entry";
import type { FieldType, RunField, RunForm, RunParams, RunParamsResult } from "./types";

export type CoerceResult = { ok: true; value: unknown } | { ok: false; error: string };

type ObjectValue = Record<string, unknown>;

const FIELD_TYPES: readonly FieldType[] = ["string", "integer", "number", "boolean", "array", "object"];
const TRUE_WORDS: ReadonlySet<string> = new Set(["true", "yes", "on", "1"]);
const FALSE_WORDS: ReadonlySet<string> = new Set(["false", "no", "off", "0"]);

function isObject(value: unknown): value is ObjectValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function objectOf(value: unknown): ObjectValue {
  return isObject(value) ? value : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? oneLine(value) : "";
}

function isFieldType(value: unknown): value is FieldType {
  return typeof value === "string" && FIELD_TYPES.includes(value as FieldType);
}

function arrayType(value: unknown[]): FieldType {
  for (const entry of value) {
    if (isFieldType(entry)) return entry;
  }
  return "string";
}

function fieldType(value: unknown): FieldType {
  if (isFieldType(value)) return value;
  return Array.isArray(value) ? arrayType(value) : "string";
}

function defaultText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value) || isObject(value)) return JSON.stringify(value);
  return "";
}

function requiredNames(value: unknown): Set<string> {
  return new Set(Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);
}

function fieldFromSchema(name: string, schema: unknown, required: ReadonlySet<string>): RunField {
  const value = objectOf(schema);
  return {
    name,
    type: fieldType(value.type),
    required: required.has(name),
    description: text(value.description),
    value: defaultText(value.default),
  };
}

function fieldsFromDescribe(reply: ObjectValue): RunField[] {
  const schema = objectOf(reply.parameter_schema);
  const required = requiredNames(schema.required);
  return Object.entries(objectOf(schema.properties)).map(([name, value]) => fieldFromSchema(name, value, required));
}

export function formFromDescribe(reply: unknown, name: string, version: string): RunForm {
  const value = objectOf(reply);
  return {
    workflow: text(value.workflow_name) || name,
    version: version !== "" ? version : text(value.version),
    description: text(value.description),
    fields: fieldsFromDescribe(value),
    selected: 0,
    error: "",
  };
}

/** `form` under the session's project (`""`: none). */
export function withProject(form: RunForm, project: string): RunForm {
  return project === "" ? form : { ...form, project };
}

/** The label of the field whose words are the run's `input_files`. */
export const INPUT_FILES_FIELD = "input files";
export const INPUT_FILES_HELP = "storage keys of the input files, separated by commas or blanks";

function inferredHelp(param: WorkflowParam): string {
  const stated = text(param.description);
  if (stated !== "") return stated;
  const readers = param.usedBy.map((one) => oneLine(one)).filter((one) => one !== "");
  return readers.length === 0 ? "not in the schema: found in the definition" : `not in the schema: read by ${readers.join(", ")}`;
}

/** The type of a parameter no schema types: its default's (`config.get("workers", 2)`
 * is a number, and a run must not send it back as the text "2"); text
 * when it has none. */
function typeOfDefault(value: unknown): FieldType {
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (Array.isArray(value)) return "array";
  return isObject(value) ? "object" : "string";
}

function inferredField(param: WorkflowParam): RunField {
  const type = param.type === undefined ? typeOfDefault(param.default) : fieldType(param.type);
  return { name: param.name, type, required: param.required, description: inferredHelp(param), value: defaultText(param.default) };
}

/** `form` with the fields the definition adds (see the header). `detail`
 * null (the package could not be read): `form` as it is. */
export function withDefinition(form: RunForm, detail: WorkflowDefinitionDetail | null): RunForm {
  if (detail === null) return form;
  const spec = workflowRunSpec(detail);
  const known = new Set(form.fields.map((field) => field.name));
  const inferred = spec.params.filter((param) => !known.has(param.name)).map(inferredField);
  const hasFiles = form.fields.some((field) => field.role === "inputFiles");
  const files: RunField[] = spec.readsInputFiles && !hasFiles ? [{ name: INPUT_FILES_FIELD, type: "string", required: false, description: INPUT_FILES_HELP, value: "", role: "inputFiles" }] : [];
  return inferred.length + files.length === 0 ? form : { ...form, fields: [...form.fields, ...inferred, ...files] };
}

function failure(field: RunField, message: string): CoerceResult {
  return { ok: false, error: `${field.name} ${message}` };
}

function coerceString(field: RunField): CoerceResult {
  return { ok: true, value: field.value };
}

function coerceInteger(field: RunField, value: string): CoerceResult {
  const number = Number(value);
  return /^[+-]?\d+$/.test(value) && Number.isSafeInteger(number)
    ? { ok: true, value: number }
    : failure(field, "must be a whole number");
}

function coerceNumber(field: RunField, value: string): CoerceResult {
  const number = Number(value);
  return Number.isFinite(number) ? { ok: true, value: number } : failure(field, "must be a number");
}

function coerceBoolean(field: RunField, value: string): CoerceResult {
  const word = value.toLowerCase();
  if (TRUE_WORDS.has(word)) return { ok: true, value: true };
  if (FALSE_WORDS.has(word)) return { ok: true, value: false };
  return failure(field, "must be true or false");
}

function parseJson(value: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(value) };
  } catch {
    return { ok: false };
  }
}

function coerceArray(field: RunField, value: string): CoerceResult {
  const parsed = parseJson(value);
  return parsed.ok && Array.isArray(parsed.value)
    ? { ok: true, value: parsed.value }
    : failure(field, "must be a JSON array");
}

function coerceObject(field: RunField, value: string): CoerceResult {
  const parsed = parseJson(value);
  return parsed.ok && isObject(parsed.value)
    ? { ok: true, value: parsed.value }
    : failure(field, "must be a JSON object");
}

const COERCERS: Readonly<Record<FieldType, (field: RunField, value: string) => CoerceResult>> = {
  string: coerceString,
  integer: coerceInteger,
  number: coerceNumber,
  boolean: coerceBoolean,
  array: coerceArray,
  object: coerceObject,
};

export function coerceField(field: RunField): CoerceResult {
  const value = field.value.trim();
  if (value === "") return field.required ? failure(field, "is required") : { ok: true, value: undefined };
  return COERCERS[field.type](field, value);
}

/** The words of the `input files` field: split at commas and blanks. */
function inputFiles(form: RunForm): string[] {
  const field = form.fields.find((one) => one.role === "inputFiles");
  return field === undefined ? [] : field.value.split(/[\s,]+/u).filter((key) => key !== "");
}

/** What a run carries beside its parameters: the version, the project, the
 * input files; each only when the form has one. */
function runContext(form: RunForm): Partial<RunParams> {
  const files = inputFiles(form);
  return {
    ...(form.version === "" ? {} : { version: form.version }),
    ...(form.project ? { project_id: form.project } : {}),
    ...(files.length === 0 ? {} : { input_files: files }),
  };
}

export function formParams(form: RunForm): RunParamsResult {
  if (form.workflow === "") return { ok: false, error: "no workflow", field: 0 };
  const entries: [string, unknown][] = [];
  for (const [index, field] of form.fields.entries()) {
    if (field.role === "inputFiles") continue;
    const result = coerceField(field);
    if (!result.ok) return { ok: false, error: result.error, field: index };
    if (result.value !== undefined) entries.push([field.name, result.value]);
  }
  // fromEntries defines own keys: a field named `__proto__` stays a parameter.
  return { ok: true, params: { workflow_name: form.workflow, parameters: Object.fromEntries(entries), ...runContext(form) } };
}
