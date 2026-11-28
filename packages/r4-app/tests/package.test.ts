/** Package hygiene (the lane's own): one door to the shared packages, no
 * token handling in the browser, no raw HTML, no inline style. */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { describe, expect, test } from "vitest";

const ROOT = resolve(__dirname, "..");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx|css|html)$/.test(name) ? [path] : [];
  });
}

const SRC = files(join(ROOT, "src")).map((path) => ({ path: relative(ROOT, path), text: readFileSync(path, "utf8") }));

describe("src", () => {
  test("only src/ui.ts and src/main.tsx reach into the other packages", () => {
    const reaching = SRC.filter(({ text }) => /from\s+["']\.\.\/\.\.\/(r4-console-ui|r4-console-core)/.test(text)).map((f) => f.path);
    expect(reaching).toEqual(["src/ui.ts"]);
    const outside = SRC.filter(({ path, text }) => path !== "src/main.tsx" && /["']\.\.\/\.\.\/\.\.\//.test(text)).map((f) => f.path);
    expect(outside).toEqual([]);
  });

  test.each([
    ["dangerouslySetInnerHTML", /dangerouslySetInnerHTML/],
    ["innerHTML", /\.innerHTML\b/],
    ["localStorage", /localStorage/],
    ["sessionStorage", /sessionStorage/],
    ["document.cookie", /document\.cookie/],
    ["Authorization header", /authorization/i],
    ["eval", /\beval\(|new Function\(/],
    ["inline style prop", /\sstyle=\{/],
    ["VS Code variable", /--vscode/],
  ])("no %s", (_name, pattern) => {
    expect(SRC.filter(({ text }) => pattern.test(text)).map((f) => f.path)).toEqual([]);
  });

  test("no deployment names", () => {
    const pattern = /\b(rccs|rikyu|octopus|bdrt|ai4s)\b/i;
    const all = [...SRC, ...files(join(ROOT, "tests")).map((path) => ({ path, text: readFileSync(path, "utf8") }))];
    expect(all.filter(({ path, text }) => !path.endsWith("package.test.ts") && pattern.test(text)).map((f) => f.path)).toEqual([]);
  });
});
