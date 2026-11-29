import { isRecord } from "../parse";
import type { JsonRecord, PlanRunOptions, WorkflowDefinition } from "../types";
import { WorkflowClientError } from "../types";

export interface WorkflowDraft {
  bucket: string;
  values: Readonly<Record<string, string>>;
  additionalJson: string;
  inputFilesJson: string;
}

export type SchemaEntry = readonly [name: string, schema: JsonRecord];

export function workflowSchemaEntries(definition: WorkflowDefinition): SchemaEntry[] {
  const properties = definition.parameterSchema.properties;
  if (!isRecord(properties)) return [];
  return Object.entries(properties).map(([name, schema]) => [name, isRecord(schema) ? schema : {}] as const);
}

export function requiredWorkflowParameters(definition: WorkflowDefinition): ReadonlySet<string> {
  const required = definition.parameterSchema.required;
  return new Set(Array.isArray(required) ? required.filter((item): item is string => typeof item === "string") : []);
}

function editableEntries(definition: WorkflowDefinition): SchemaEntry[] {
  return workflowSchemaEntries(definition).filter(([name]) => name !== "bucket");
}

function defaultText(schema: JsonRecord): string {
  const value = schema.default;
  if (value === undefined) return "";
  return typeof value === "string" && schema.type === "string" ? value : JSON.stringify(value, null, 2) ?? "";
}

export function createWorkflowDraft(definition: WorkflowDefinition): WorkflowDraft {
  const values = Object.fromEntries(editableEntries(definition).map(([name, schema]) => [name, defaultText(schema)]));
  return { bucket: "", values, additionalJson: "{}", inputFilesJson: "" };
}

function invalid(code: string, message: string): never {
  throw new WorkflowClientError(code, message);
}

function parsedJson(raw: string, label: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return invalid("invalid_parameter_json", `${label} must be valid JSON; no value was coerced or submitted`);
  }
}

function schemaType(schema: JsonRecord): unknown {
  return schema.type;
}

function parseNumber(name: string, raw: string, integer: boolean): number {
  const value = parsedJson(raw, `Parameter ${name}`);
  if (typeof value !== "number" || !Number.isFinite(value) || (integer && !Number.isInteger(value))) {
    return invalid("invalid_parameter_type", `Parameter ${name} must be ${integer ? "an integer" : "a number"}`);
  }
  return value;
}

function parameterValue(name: string, schema: JsonRecord, raw: string): unknown {
  const type = schemaType(schema);
  if (type === "string") return raw;
  if (type === "boolean") {
    if (raw === "true") return true;
    if (raw === "false") return false;
    return invalid("invalid_parameter_type", `Parameter ${name} must be true or false`);
  }
  if (type === "number" || type === "integer") return parseNumber(name, raw, type === "integer");
  const value = parsedJson(raw, `Parameter ${name}`);
  if (type === "object" && !isRecord(value)) return invalid("invalid_parameter_type", `Parameter ${name} must be an object`);
  if (type === "array" && !Array.isArray(value)) return invalid("invalid_parameter_type", `Parameter ${name} must be an array`);
  return value;
}

function schemaParameters(definition: WorkflowDefinition, draft: WorkflowDraft): JsonRecord {
  const required = requiredWorkflowParameters(definition);
  const entries = editableEntries(definition).flatMap(([name, schema]) => {
    const raw = draft.values[name] ?? "";
    if (raw === "" && !required.has(name)) return [];
    if (raw === "") return invalid("required_parameter", `Required workflow parameter ${name} is missing`);
    return [[name, parameterValue(name, schema, raw)] as const];
  });
  return Object.fromEntries(entries);
}

function additionalParameters(definition: WorkflowDefinition, raw: string): JsonRecord {
  if (!raw.trim()) return {};
  const value = parsedJson(raw, "Additional parameters");
  if (!isRecord(value)) return invalid("invalid_parameter_json", "Additional parameters must be valid JSON containing one object");
  if (definition.parameterSchema.additionalProperties === false && Object.keys(value).length > 0) {
    return invalid("additional_parameters_not_allowed", "This definition does not allow non-schema additional parameters");
  }
  return value;
}

function mergedParameters(definition: WorkflowDefinition, draft: WorkflowDraft): JsonRecord {
  const parameters: JsonRecord = { ...schemaParameters(definition, draft), bucket: draft.bucket };
  const additional = additionalParameters(definition, draft.additionalJson);
  const collision = Object.keys(additional).find((key) => Object.prototype.hasOwnProperty.call(parameters, key));
  if (collision) return invalid("duplicate_parameter", `Additional parameter ${collision} duplicates a schema or bucket field`);
  return { ...parameters, ...additional };
}

function inputFiles(raw: string): readonly string[] | undefined {
  if (!raw.trim()) return undefined;
  const value = parsedJson(raw, "Input files");
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    return invalid("invalid_input_files", "Input files must be a JSON array of exact object-key strings");
  }
  return value as string[];
}

export function workflowPlanOptions(definition: WorkflowDefinition, draft: WorkflowDraft): PlanRunOptions {
  if (!draft.bucket) return invalid("output_bucket_required", "Select a caller-owned input bucket with its -output pair");
  return { parameters: mergedParameters(definition, draft), inputFiles: inputFiles(draft.inputFilesJson) };
}
