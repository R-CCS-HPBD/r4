/**
 * The inputs a workflow declares, read from its `parameter_schema` (JSON
 * Schema as the server returns it). Only what the schema states is shown.
 */

export interface WorkflowInputField {
  name: string;
  type: string;
  required: boolean;
  description: string;
  /** `undefined` when the schema gives no default. */
  default?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeLabel(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter((entry) => typeof entry === "string").join(" or ");
  return "";
}

function inputField(name: string, property: unknown, required: Set<string>): WorkflowInputField {
  const declared = isRecord(property) ? property : {};
  const field: WorkflowInputField = {
    name,
    type: typeLabel(declared.type),
    required: required.has(name),
    description: typeof declared.description === "string" ? declared.description : "",
  };
  if ("default" in declared) field.default = declared.default;
  return field;
}

/** The declared inputs in schema order; empty when the schema names none. */
export function workflowInputFields(schema: unknown): WorkflowInputField[] {
  if (!isRecord(schema) || !isRecord(schema.properties)) return [];
  const required = new Set(
    Array.isArray(schema.required)
      ? schema.required.filter((name): name is string => typeof name === "string")
      : [],
  );
  return Object.entries(schema.properties).map(([name, property]) =>
    inputField(name, property, required));
}

const EMPTY_BY_TYPE: Record<string, unknown> = {
  string: "",
  number: 0,
  integer: 0,
  boolean: false,
  array: [],
  object: {},
};

function templateValue(field: WorkflowInputField): unknown {
  if (field.default !== undefined) return field.default;
  const first = field.type.split(" or ")[0] ?? "";
  return first in EMPTY_BY_TYPE ? EMPTY_BY_TYPE[first] : null;
}

/**
 * The parameters JSON with every declared input present. Values already typed
 * are kept; throws when the current text is not a JSON object.
 */
export function fillInputTemplate(current: string, fields: WorkflowInputField[]): string {
  let parsed: unknown;
  try {
    parsed = current.trim() ? JSON.parse(current) : {};
  } catch (error) {
    throw new Error("Fix the JSON in Input parameters first; the template keeps what you typed.", {
      cause: error,
    });
  }
  if (!isRecord(parsed)) {
    throw new Error("Input parameters must be a JSON object before the template can be added.");
  }
  const filled: Record<string, unknown> = {};
  for (const field of fields) {
    filled[field.name] = field.name in parsed ? parsed[field.name] : templateValue(field);
  }
  return JSON.stringify({ ...filled, ...parsed }, null, 2);
}

export function defaultText(field: WorkflowInputField): string {
  return field.default === undefined ? "" : JSON.stringify(field.default) ?? "";
}
