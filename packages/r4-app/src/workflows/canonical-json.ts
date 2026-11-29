import { WorkflowClientError } from "./types";

/** The number token UMRS/Python parsed, without changing the public JS DTO. */
interface SourceNumber {
  value: number;
  float: boolean;
}

type Container = Record<string, unknown> | unknown[];
type Restoration = { value: unknown; sourceNumber?: SourceNumber };

const NUMBER_TOKEN = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const ASCII_ESCAPES: Readonly<Record<number, string>> = {
  0x08: "\\b",
  0x09: "\\t",
  0x0a: "\\n",
  0x0c: "\\f",
  0x0d: "\\r",
  0x22: '\\"',
  0x5c: "\\\\",
};
const SOURCE_NUMBERS = new WeakMap<object, ReadonlyMap<string, SourceNumber>>();

function invalidCanonical(message: string): never {
  throw new WorkflowClientError("plan_binding_mismatch", message);
}

function invalidOwner(message: string): never {
  throw new WorkflowClientError("invalid_owner_response", message);
}

function isContainer(value: unknown): value is Container {
  return typeof value === "object" && value !== null;
}

/** Ensure Python int tokens never lose precision through a JavaScript Number. */
function restoreSourceNumber(raw: string): SourceNumber {
  const value = Number(raw);
  const float = raw.includes(".") || raw.includes("e") || raw.includes("E");
  if (!Number.isFinite(value)) invalidOwner("Owner response contained a non-finite number");
  if (!float && !Number.isSafeInteger(value)) {
    invalidOwner("Owner response contained an integer outside JavaScript's exact safe range");
  }
  return { value, float };
}

function sourceToken(value: unknown, prefix: string, tokens: readonly string[]): SourceNumber | null {
  if (typeof value !== "string" || !value.startsWith(prefix) || !value.endsWith("__")) return null;
  const index = Number(value.slice(prefix.length, -2));
  const raw = tokens[index];
  if (raw === undefined || value !== `${prefix}${index}__`) return null;
  return restoreSourceNumber(raw);
}

function restoreValue(value: unknown, prefix: string, tokens: readonly string[]): Restoration {
  if (isContainer(value)) return restoreContainer(value, prefix, tokens);
  const sourceNumber = sourceToken(value, prefix, tokens);
  return sourceNumber ? { value: sourceNumber.value, sourceNumber } : { value };
}

function restoreContainer(container: Container, prefix: string, tokens: readonly string[]): Restoration {
  const row = container as Record<string, unknown>;
  const numbers = new Map<string, SourceNumber>();
  for (const key of Object.keys(row)) {
    const restored = restoreValue(row[key], prefix, tokens);
    row[key] = restored.value;
    if (restored.sourceNumber) numbers.set(key, restored.sourceNumber);
  }
  if (numbers.size > 0) SOURCE_NUMBERS.set(container, numbers);
  return { value: container };
}

function stringEnd(raw: string, start: number): number {
  let index = start + 1;
  while (index < raw.length) {
    if (raw[index] === "\\") index += 2;
    else if (raw[index] === '"') return index + 1;
    else index += 1;
  }
  return raw.length;
}

/**
 * Replace only out-of-string JSON number tokens before native JSON.parse.
 * The sentinel prefix is absent from the source, so an owner string cannot be
 * mistaken for a number while the native parser still validates all JSON.
 */
function tagNumbers(raw: string, tokens: string[], prefix: string): string {
  let output = "";
  let index = 0;
  while (index < raw.length) {
    if (raw[index] === '"') {
      const end = stringEnd(raw, index);
      output += raw.slice(index, end);
      index = end;
      continue;
    }
    NUMBER_TOKEN.lastIndex = index;
    const match = NUMBER_TOKEN.exec(raw);
    if (!match) {
      output += raw[index];
      index += 1;
      continue;
    }
    tokens.push(match[0]);
    output += `"${prefix}${tokens.length - 1}__"`;
    index += match[0].length;
  }
  return output;
}

/** Parse normal JS DTOs while privately retaining Python's int/float distinction. */
export function parseOwnerJson(raw: string): unknown {
  const tokens: string[] = [];
  let prefix = "__R4_JSON_NUMBER_";
  while (raw.includes(prefix)) prefix += "_";
  try {
    const tagged = tagNumbers(raw, tokens, prefix);
    return restoreValue(JSON.parse(tagged) as unknown, prefix, tokens).value;
  } catch (error) {
    if (error instanceof WorkflowClientError) throw error;
    return invalidOwner("Owner response was not JSON");
  }
}

/** Preserve private source-number tags across the existing detached authority copy. */
export function copyCanonicalJsonMetadata(source: unknown, target: unknown, seen = new WeakSet<object>()): void {
  if (!isContainer(source) || !isContainer(target) || seen.has(source)) return;
  seen.add(source);
  const numbers = SOURCE_NUMBERS.get(source);
  if (numbers) SOURCE_NUMBERS.set(target, new Map(numbers));
  const sourceRow = source as Record<string, unknown>;
  const targetRow = target as Record<string, unknown>;
  for (const key of Object.keys(sourceRow)) {
    copyCanonicalJsonMetadata(sourceRow[key], targetRow[key], seen);
  }
}

function unicodeEscape(codeUnit: number): string {
  return `\\u${codeUnit.toString(16).padStart(4, "0")}`;
}

/** Python json.dumps(..., ensure_ascii=True), including UTF-16 surrogate pairs. */
function canonicalString(value: string): string {
  let output = '"';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const escaped = ASCII_ESCAPES[code];
    if (escaped) output += escaped;
    else if (code < 0x20 || code >= 0x80) output += unicodeEscape(code);
    else output += value[index];
  }
  return `${output}"`;
}

/** Python compares Unicode code points; JS default sort compares UTF-16 units. */
function compareUnicode(left: string, right: string): number {
  const leftPoints = Array.from(left, (character) => character.codePointAt(0)!);
  const rightPoints = Array.from(right, (character) => character.codePointAt(0)!);
  const shared = Math.min(leftPoints.length, rightPoints.length);
  for (let index = 0; index < shared; index += 1) {
    const difference = leftPoints[index]! - rightPoints[index]!;
    if (difference !== 0) return difference;
  }
  return leftPoints.length - rightPoints.length;
}

/** Python repr(float): shortest round-trip digits, Python's fixed/exponent bounds. */
function canonicalFloat(value: number): string {
  if (Object.is(value, -0)) return "-0.0";
  if (value === 0) return "0.0";
  const sign = value < 0 ? "-" : "";
  const [coefficient, exponentText] = Math.abs(value).toExponential().split("e");
  const exponent = Number(exponentText);
  const digits = coefficient.replace(".", "");
  if (exponent < -4 || exponent >= 16) {
    const mantissa = digits.length === 1 ? digits : `${digits[0]}.${digits.slice(1)}`;
    const power = String(Math.abs(exponent)).padStart(2, "0");
    return `${sign}${mantissa}e${exponent < 0 ? "-" : "+"}${power}`;
  }
  if (exponent < 0) return `${sign}0.${"0".repeat(-exponent - 1)}${digits}`;
  const integerDigits = exponent + 1;
  if (digits.length <= integerDigits) return `${sign}${digits.padEnd(integerDigits, "0")}.0`;
  return `${sign}${digits.slice(0, integerDigits)}.${digits.slice(integerDigits)}`;
}

function directNumber(value: number): string {
  if (!Number.isFinite(value)) invalidCanonical("Workflow JSON must contain only finite numbers");
  if (Number.isInteger(value)) {
    if (!Number.isSafeInteger(value)) invalidCanonical("Workflow integers must be within JavaScript's exact safe range");
    return String(value);
  }
  return canonicalFloat(value);
}

function sourceNumber(value: number, source: SourceNumber | undefined): string {
  if (!source) return directNumber(value);
  if (!Object.is(value, source.value)) invalidCanonical("A parsed workflow number no longer matches its source token");
  return source.float ? canonicalFloat(value) : String(value);
}

function canonicalValue(value: unknown, source?: SourceNumber): string {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    return `[${Array.from(value, (item, index) => canonicalValue(item, SOURCE_NUMBERS.get(value)?.get(String(index)))).join(",")}]`;
  }
  if (isContainer(value)) {
    const row = value as Record<string, unknown>;
    const entries = Object.keys(row)
      .sort(compareUnicode)
      .map((key) => `${canonicalString(key)}:${canonicalValue(row[key], SOURCE_NUMBERS.get(value)?.get(key))}`);
    return `{${entries.join(",")}}`;
  }
  if (typeof value === "string") return canonicalString(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return sourceNumber(value, source);
  return invalidCanonical("Workflow plans and submissions must contain only finite JSON values");
}

/** Exact bytes UMRS canonical_json verifies after its own JSON decode. */
export function canonicalWorkflowJson(value: unknown): string {
  return canonicalValue(value);
}

function numberEquality(left: unknown, right: unknown): boolean {
  if (typeof left !== "number" || typeof right !== "number") return false;
  if (!Number.isFinite(left) || !Number.isFinite(right)) {
    return invalidCanonical("Workflow JSON must contain only finite numbers");
  }
  return left === right;
}

function arrayEquality(left: unknown, right: unknown): boolean {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  return left.every((item, index) => sameWorkflowJson(item, right[index]));
}

function recordEquality(left: Container, right: Container): boolean {
  const leftRow = left as Record<string, unknown>;
  const rightRow = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRow);
  const rightKeys = Object.keys(rightRow);
  return leftKeys.length === rightKeys.length && leftKeys.every((key) =>
    Object.prototype.hasOwnProperty.call(rightRow, key) && sameWorkflowJson(leftRow[key], rightRow[key]));
}

/** Existing structural JSON semantics remain numeric-value based, not lexeme based. */
export function sameWorkflowJson(left: unknown, right: unknown): boolean {
  if (typeof left === "number" || typeof right === "number") return numberEquality(left, right);
  if (left === null || right === null) return left === right;
  if (Array.isArray(left) || Array.isArray(right)) return arrayEquality(left, right);
  if (isContainer(left) && isContainer(right)) return recordEquality(left, right);
  return left === right;
}
