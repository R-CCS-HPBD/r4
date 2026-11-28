/**
 * The lint rule of the core (plan section 3): src/ is framework-free.
 *
 * Every import in src/ is a relative path that stays inside src/. That bans
 * solid, opentui, react, `bun:*`, `node:*` and any other package by
 * construction. Ambient globals (`Bun`, `process`, `document`) are banned by
 * the type check: tsconfig.json compiles src/ with no ambient types and no
 * DOM lib (`bun run typecheck`).
 *
 * `types: []` and `lib` stop only the automatic inclusion, so this file also
 * bans what would bring the globals back or silence the check: a
 * triple-slash reference directive, an ambient `declare`, a `@ts-ignore`
 * style comment, and `globalThis` outside the files named in HOST_READERS
 * (review of UX-C1, 2026-11-24).
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const PACKAGE = resolve(import.meta.dir, "..", "..");
const SRC = join(PACKAGE, "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|js|mjs)$/.test(name) ? [path] : [];
  });
}

/** Module specifiers of static imports, re-exports, dynamic imports and require(). */
export function specifiers(source: string): string[] {
  const patterns = [
    /^\s*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/gm,
    /^\s*import\s*['"]([^'"]+)['"]/gm,
    /\b(?:import|require)\s*\(\s*['"`]([^'"`]+)['"`]/g,
  ];
  return patterns.flatMap((pattern) => Array.from(source.matchAll(pattern), (m) => m[1] as string));
}

/** Why a specifier is not allowed in `file`, or null when it is. */
export function violation(file: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return "not a relative import";
  const target = resolve(dirname(file), specifier);
  return target === SRC || target.startsWith(SRC + sep) ? null : "leaves src/";
}

/** The files that read a host function through `globalThis`, each with a
 * pure fallback. A new entry needs the same: no host, same result. */
const HOST_READERS = ["src/lib/markdown-wrap.ts", "src/lib/term-width.ts"];

const ESCAPES: [RegExp, string][] = [
  [/^\s*\/\/\/\s*<(?:reference|amd-)/m, "triple-slash directive"],
  [/^\s*(?:export\s+)?declare\s+(?!type\b|interface\b)/m, "ambient declaration"],
  [/@ts-(?:ignore|nocheck|expect-error)/, "type check silenced"],
];

/** The ways `source` gets around the type check's ban on ambient globals. */
export function escapes(file: string, source: string): string[] {
  const found = ESCAPES.filter(([pattern]) => pattern.test(source)).map(([, why]) => why);
  const reader = HOST_READERS.includes(relative(PACKAGE, file).split(sep).join("/"));
  return !reader && /\bglobalThis\b/.test(source) ? [...found, "globalThis outside HOST_READERS"] : found;
}

describe("core purity", () => {
  test("the scanner sees every import form", () => {
    const source = [
      'import { a } from "solid-js";',
      "import type { B } from '@opentui/core';",
      'import "node:fs";',
      "export * from \"./ok\";",
      "import {",
      "  c,",
      '} from "../lib/also-ok";',
      'const d = await import("bun:test");',
      'const e = require("react");',
    ].join("\n");
    expect(specifiers(source).sort()).toEqual(
      ["solid-js", "@opentui/core", "node:fs", "./ok", "../lib/also-ok", "bun:test", "react"].sort(),
    );
  });

  test("a package import and an import that leaves src/ are violations", () => {
    const file = join(SRC, "view", "x.ts");
    expect(violation(file, "solid-js")).toBe("not a relative import");
    expect(violation(file, "node:fs")).toBe("not a relative import");
    expect(violation(file, "../../../r4-tui-v3/src/stores")).toBe("leaves src/");
    expect(violation(file, "../lib/tool-args")).toBeNull();
  });

  test("src/ imports nothing but its own files", () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(10);
    const found = files.flatMap((file) =>
      specifiers(readFileSync(file, "utf8"))
        .map((specifier) => ({ specifier, why: violation(file, specifier) }))
        .filter((hit) => hit.why !== null)
        .map((hit) => `${relative(PACKAGE, file)}: "${hit.specifier}" ${hit.why}`),
    );
    expect(found).toEqual([]);
  });

  test("the scanner sees every way around the ambient-global ban", () => {
    const file = join(SRC, "view", "x.ts");
    const hit = (source: string) => escapes(file, source);
    expect(hit('/// <reference types="bun" />\nexport const a = Bun.version;')).toEqual(["triple-slash directive"]);
    expect(hit('  ///<reference lib="dom" />')).toEqual(["triple-slash directive"]);
    expect(hit('/// <reference path="../../node_modules/bun-types/index.d.ts" />')).toEqual(["triple-slash directive"]);
    expect(hit("declare const process: { pid: number };")).toEqual(["ambient declaration"]);
    expect(hit("declare global {\n  var document: unknown;\n}")).toEqual(["ambient declaration"]);
    expect(hit('export declare function fetch(url: string): unknown;\ndeclare module "x";')).toEqual(["ambient declaration"]);
    expect(hit("// @ts-ignore\nconst pid = process.pid;")).toEqual(["type check silenced"]);
    expect(hit("// @ts-nocheck")).toEqual(["type check silenced"]);
    expect(hit("const doc = (globalThis as { document?: unknown }).document;")).toEqual(["globalThis outside HOST_READERS"]);
    expect(escapes(join(SRC, "lib", "markdown-wrap.ts"), "const w = (globalThis as Host).Bun;")).toEqual([]);
    expect(hit("/** A doc comment. */\nexport type A = { declared: true };\n// three slashes: ///")).toEqual([]);
  });

  test("src/ has no way around the ambient-global ban", () => {
    const found = sourceFiles(SRC).flatMap((file) =>
      escapes(file, readFileSync(file, "utf8")).map((why) => `${relative(PACKAGE, file)}: ${why}`),
    );
    expect(found).toEqual([]);
  });

  test("every host reader exists", () => {
    for (const file of HOST_READERS) expect(statSync(join(PACKAGE, file)).isFile()).toBe(true);
  });

  test("src/ is compiled without ambient types or the DOM lib", () => {
    const config = JSON.parse(readFileSync(join(PACKAGE, "tsconfig.json"), "utf8"));
    expect(config.compilerOptions.types).toEqual([]);
    expect(config.compilerOptions.lib).toEqual(["ES2023"]);
    expect(config.include).toEqual(["src/**/*"]);
  });
});
