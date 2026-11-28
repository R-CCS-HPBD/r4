/**
 * A validator for the part of JSON Schema 2020-12 that
 * `contracts/view/v1/view.schema.json` uses, so the contract tests need no
 * dependency. `tests/test_view_contract_drift.py` (repository root) checks
 * the same fixtures with the `jsonschema` package; a keyword this file does
 * not know throws, so the two cannot quietly disagree.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const REPO = resolve(import.meta.dir, "..", "..", "..", "..");
export const CONTRACT = join(REPO, "contracts", "view", "v1");
export const SCHEMA_PATH = join(CONTRACT, "view.schema.json");
export const FIXTURES = join(CONTRACT, "fixtures");

type Json = unknown;
type Node = Record<string, Json>;

export interface Schema extends Node {
  $defs: Record<string, Node>;
}

export function loadSchema(): Schema {
  return JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as Schema;
}

export function schemaDigest(): string {
  return createHash("sha256").update(readFileSync(SCHEMA_PATH)).digest("hex");
}

/** The JSON documents of a `.jsonl` fixture. */
export function fixtureLines<T = Node>(name: string): T[] {
  return readFileSync(join(FIXTURES, name), "utf8")
    .split("\n")
    .filter((raw) => raw.trim())
    .map((raw) => JSON.parse(raw) as T);
}

function isObject(value: Json): value is Node {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const TYPES: Record<string, (value: Json) => boolean> = {
  string: (value) => typeof value === "string",
  number: (value) => typeof value === "number" && Number.isFinite(value),
  integer: (value) => Number.isInteger(value),
  boolean: (value) => typeof value === "boolean",
  null: (value) => value === null,
  array: (value) => Array.isArray(value),
  object: isObject,
};

type Check = (ctx: Context, rule: Json, value: Json, path: string, node: Node) => string[];

interface Context {
  defs: Record<string, Node>;
}

const fail = (path: string, text: string): string[] => [`${path || "/"}: ${text}`];

function branches(ctx: Context, rule: Json, value: Json, path: string): number {
  return (rule as Node[]).filter((branch) => check(ctx, branch, value, path).length === 0).length;
}

function properties(ctx: Context, rule: Json, value: Json, path: string, node: Node): string[] {
  if (!isObject(value)) return [];
  const known = rule as Record<string, Node>;
  const errors = Object.keys(value).flatMap((key) => {
    if (Object.hasOwn(known, key)) return check(ctx, known[key] as Node, value[key], `${path}/${key}`);
    return node.additionalProperties === false ? fail(`${path}/${key}`, "not in the contract") : [];
  });
  return errors;
}

function required(_ctx: Context, rule: Json, value: Json, path: string): string[] {
  if (!isObject(value)) return [];
  return (rule as string[]).filter((key) => !Object.hasOwn(value, key)).flatMap((key) => fail(`${path}/${key}`, "missing"));
}

function items(ctx: Context, rule: Json, value: Json, path: string): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item, index) => check(ctx, rule as Node, item, `${path}/${index}`));
}

const atLeast = (limit: Json, actual: number | undefined): boolean => actual === undefined || actual >= (limit as number);

const CHECKS: Record<string, Check> = {
  $ref: (ctx, rule, value, path) => check(ctx, ctx.defs[(rule as string).replace("#/$defs/", "")] as Node, value, path),
  const: (_ctx, rule, value, path) => (value === rule ? [] : fail(path, `must be ${JSON.stringify(rule)}`)),
  enum: (_ctx, rule, value, path) => ((rule as Json[]).includes(value) ? [] : fail(path, `not one of ${JSON.stringify(rule)}`)),
  type: (_ctx, rule, value, path) => ((TYPES[rule as string] as (v: Json) => boolean)(value) ? [] : fail(path, `not ${rule as string}`)),
  minLength: (_ctx, rule, value, path) =>
    atLeast(rule, typeof value === "string" ? value.length : undefined) ? [] : fail(path, "too short"),
  minimum: (_ctx, rule, value, path) => (atLeast(rule, typeof value === "number" ? value : undefined) ? [] : fail(path, "too small")),
  anyOf: (ctx, rule, value, path) => (branches(ctx, rule, value, path) >= 1 ? [] : fail(path, "matches no anyOf branch")),
  oneOf: (ctx, rule, value, path) => (branches(ctx, rule, value, path) === 1 ? [] : fail(path, "must match exactly one op")),
  properties,
  required,
  items,
};

/** Keywords that say nothing about a value, or that `properties` reads. */
const SILENT = new Set(["description", "additionalProperties", "x-const", "x-known", "x-keys-const"]);

function check(ctx: Context, node: Node, value: Json, path: string): string[] {
  return Object.keys(node).flatMap((keyword) => {
    if (SILENT.has(keyword)) return [];
    const rule = CHECKS[keyword];
    if (!rule) throw new Error(`tests/view/schema.ts does not know the keyword ${keyword}`);
    return rule(ctx, node[keyword], value, path, node);
  });
}

/** What is wrong with `value` as a `$defs/<name>` (ViewOp by default); empty when valid. */
export function violations(schema: Schema, value: Json, name = "ViewOp"): string[] {
  return check({ defs: schema.$defs }, schema.$defs[name] as Node, value, "");
}
