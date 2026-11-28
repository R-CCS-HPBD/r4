/**
 * Package hygiene (UX-W1): no `--vscode` variable left in the package; the
 * source reaches the core only through src/core.ts and imports nothing of
 * the TUI, the VS Code API or a node built-in.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { describe, expect, test } from "vitest";

const PKG = resolve(__dirname, "..");
const SRC = join(PKG, "src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

const sources = files(SRC).filter((path) => /\.(ts|tsx|css)$/.test(path));

function imports(text: string): string[] {
  return Array.from(text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g), (m) => m[1] as string);
}

describe("package hygiene", () => {
  test("no --vscode variable in the package source", () => {
    const hits = sources.filter((path) => readFileSync(path, "utf8").includes("--vscode"));
    expect(hits.map((path) => relative(PKG, path))).toEqual([]);
  });

  test("only src/core.ts reaches into the core", () => {
    const offenders = sources.filter((path) => {
      if (path.endsWith(join("src", "core.ts"))) return false;
      return imports(readFileSync(path, "utf8")).some((spec) => spec.includes("r4-console-core"));
    });
    expect(offenders.map((path) => relative(PKG, path))).toEqual([]);
  });

  test("imports only react, react-dom and relative paths", () => {
    const bad: string[] = [];
    for (const path of sources) {
      for (const spec of imports(readFileSync(path, "utf8"))) {
        const allowed = spec.startsWith(".") || /^react(-dom)?(\/|$)/.test(spec);
        if (!allowed || spec.includes("r4-tui-v3") || spec.includes("vscode")) bad.push(`${relative(PKG, path)}: ${spec}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
