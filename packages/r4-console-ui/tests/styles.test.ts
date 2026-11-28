/**
 * The tokens mapping and src/styles/console.css: every class the package
 * puts in the DOM has a rule; colours, spacing and fonts come only from
 * `--r4-*` properties that packages/r4-design/tokens.css defines; no
 * VS Code theme variable anywhere in the package (UX-W1 acceptance).
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, test } from "vitest";

import {
  COMPONENT_CLASSES,
  REGIONS,
  STATE_COLOR,
  STYLES,
  STYLE_CLASS,
  TOKEN_VARS,
  TONE_COLOR,
  regionClass,
  styleClass,
  toneClass,
} from "../src/tokens";

const PKG = resolve(__dirname, "..");
const css = readFileSync(resolve(PKG, "src", "styles", "console.css"), "utf8");
const tokensCss = readFileSync(resolve(PKG, "..", "r4-design", "tokens.css"), "utf8");

/** Class names that have a rule: `.name` followed by a selector boundary. */
function definedClasses(text: string): Set<string> {
  const stripped = text.replace(/\/\*[\s\S]*?\*\//g, "");
  const names = new Set<string>();
  for (const match of stripped.matchAll(/\.([a-zA-Z][\w-]*)(?=[\s,:.{>[+~)])/g)) names.add(match[1] as string);
  return names;
}

function definedTokens(text: string): Set<string> {
  return new Set(Array.from(text.matchAll(/(--r4-[\w-]+)\s*:/g), (m) => m[1] as string));
}

const TONES = ["running", "needs", "done", "failed", "stopped", "waiting"] as const;

describe("tokens mapping", () => {
  test("every style has its class", () => {
    for (const style of STYLES) expect(styleClass(style)).toBe(`r4-s-${style}`);
    expect(Object.keys(STYLE_CLASS).sort()).toEqual([...STYLES].sort());
    expect(styleClass(undefined)).toBe("");
    expect(styleClass("sparkle")).toBe("");
    expect(styleClass("__proto__")).toBe("");
  });

  test("regions and tones", () => {
    for (const region of REGIONS) expect(regionClass(region)).toBe(`r4-region-${region}`);
    expect(regionClass("side")).toBe("r4-region-thread");
    expect(toneClass("needs")).toBe("r4-tone-needs");
  });

  test("every colour token exists in r4-design", () => {
    const defined = definedTokens(tokensCss);
    for (const name of [...TOKEN_VARS, ...Object.values(STATE_COLOR), ...Object.values(TONE_COLOR)]) {
      expect(defined.has(name), name).toBe(true);
    }
  });
});

describe("console.css", () => {
  const defined = definedClasses(css);

  test("has a rule for every style, region, tone and component class", () => {
    const wanted = [
      ...Object.values(STYLE_CLASS),
      ...REGIONS.map(regionClass),
      ...TONES.map(toneClass),
      ...COMPONENT_CLASSES,
    ];
    const missing = wanted.filter((name) => !defined.has(name));
    expect(missing).toEqual([]);
  });

  test("each state style is coloured by its token", () => {
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [state, token] of Object.entries(STATE_COLOR)) {
      const rule = new RegExp(`\\.r4-s-${state}\\b[^{]*\\{[^}]*var\\(${token}\\)`);
      expect(rule.test(stripped), `.r4-s-${state} uses var(${token})`).toBe(true);
    }
  });

  test("reads only the r4 tokens it names", () => {
    const used = new Set(Array.from(css.matchAll(/var\((--[\w-]+)/g), (m) => m[1] as string));
    expect(used.size).toBeGreaterThan(0);
    const unknown = [...used].filter((name) => !TOKEN_VARS.includes(name));
    expect(unknown).toEqual([]);
  });

  test("hard-codes no colour", () => {
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(stripped).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(stripped).not.toMatch(/\brgba?\(/);
  });

  test("keeps the rows' blanks and does not wrap them", () => {
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(stripped).toMatch(/\.r4-row\b[^{]*\{[^}]*white-space:\s*pre\s*;/);
    expect(stripped).toMatch(/\.r4-rows\b[^{]*\{[^}]*font-family:\s*var\(--r4-font-mono\)/);
  });
});
