/** The app's colours and button roles (UX review 2026-12-30,
 * web-next-rubric-35 and -38): a light scheme that follows the system,
 * with text that can be read on it, and one look per button role. Read
 * from the style sheets themselves. */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, test } from "vitest";

const read = (...parts: string[]): string => readFileSync(resolve(__dirname, "..", ...parts), "utf8");

const TOKENS = read("..", "r4-design", "tokens.css");
const LIGHT = read("src", "theme-light.css");
const APP = read("src", "app.css");
const MAIN = read("src", "main.tsx");
const INDEX = read("index.html");

/** `--name: #rrggbb` declarations of `css`. */
function colours(css: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of css.matchAll(/(--r4-[a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) found.set(match[1]!, match[2]!);
  return found;
}

function luminance(hex: string): number {
  const channel = (at: number): number => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const SURFACES = ["--r4-surface-base", "--r4-surface-raised", "--r4-surface-overlay"];
const TEXTS = [
  "--r4-text-primary",
  "--r4-text-secondary",
  "--r4-text-muted",
  "--r4-accent",
  "--r4-accent-secondary",
  "--r4-success",
  "--r4-warning",
  "--r4-error",
  "--r4-info",
];

describe("the light scheme (web-next-rubric-35)", () => {
  const light = colours(LIGHT);
  const dark = colours(TOKENS);

  test("it is chosen by the system's preference alone, after the tokens", () => {
    expect(LIGHT.replace(/\/\*[\s\S]*?\*\//g, "").trimStart().startsWith("@media (prefers-color-scheme: light)")).toBe(true);
    expect(MAIN.indexOf('"./theme-light.css"')).toBeGreaterThan(MAIN.indexOf("r4-design/tokens.css"));
    expect(MAIN.indexOf('"./theme-light.css"')).toBeLessThan(MAIN.indexOf("console.css"));
    expect(INDEX).toContain('<meta name="color-scheme" content="dark light" />');
    // The browser's own parts follow, and the light rule comes after the dark one.
    const darkRule = APP.search(/:root \{\s*color-scheme: dark;/);
    const lightRule = APP.search(/@media \(prefers-color-scheme: light\) \{\s*:root \{\s*color-scheme: light;/);
    expect(darkRule).toBeGreaterThan(-1);
    expect(lightRule).toBeGreaterThan(darkRule);
  });

  test("every colour of the dark palette has a light value that differs", () => {
    const names = [...SURFACES, ...TEXTS, "--r4-surface-border"];
    for (const name of names) {
      expect(light.get(name), name).toBeDefined();
      expect(light.get(name), name).not.toBe(dark.get(name));
    }
    // Light: the surfaces are light and the text dark.
    expect(luminance(light.get("--r4-surface-base")!)).toBeGreaterThan(0.8);
    expect(luminance(light.get("--r4-text-primary")!)).toBeLessThan(0.05);
  });

  test.each(TEXTS)("%s is at least 4.5:1 on every surface", (name) => {
    for (const surface of SURFACES) {
      expect(contrast(light.get(name)!, light.get(surface)!), `${name} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("the text of a primary button is at least 4.5:1 on its fill", () => {
    expect(APP).toMatch(/color-scheme: light;\s*--r4-app-primary: var\(--r4-accent\);/);
    expect(contrast(light.get("--r4-text-on-accent")!, light.get("--r4-accent")!)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("no page of the app has colours of its own (web-next-rubric-35)", () => {
  test.each([
    ["src", "app.css"],
    ["src", "workflows", "workflows.css"],
    ["src", "models", "model-services.css"],
    ["..", "r4-console-ui", "src", "styles", "console.css"],
  ])("%s %s %s %s", (...parts) => {
    const css = read(...parts.filter((part) => part !== undefined)).replace(/\/\*[\s\S]*?\*\//g, "");
    // A colour is a token; a literal is allowed only as the fallback of one.
    const literals = [...css.matchAll(/(?<!var\(--r4-[a-z-]+, )#[0-9a-fA-F]{3,8}\b/g)].map((match) => match[0]);
    expect(literals).toEqual([]);
    expect(css).not.toMatch(/:\s*(white|black)\b/);
  });
});

/** The rules of `css` (comments taken out): [all, selectors, declarations]. */
function rules(css: string): RegExpMatchArray[] {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)];
}

describe("one look per button role (web-next-rubric-38)", () => {
  /** The declarations of the rule whose selector list contains `selector`. */
  function ruleWith(selector: string): string {
    const rule = rules(APP).find((match) => match[1]!.split(/,(?![^(]*\))/).some((part) => part.trim() === selector));
    if (rule === undefined) throw new Error(`no rule for ${selector}`);
    return rule[2]!;
  }

  test("the default role is one rule for every button of the app and of the gate", () => {
    const rule = ruleWith(":where(.r4-app, .r4-app-gate) :where(button)");
    expect(rule).toContain("border: 1px solid var(--r4-surface-border);");
    expect(rule).toContain("background: var(--r4-surface-raised);");
    expect(rule).toContain("border-radius: var(--r4-radius-sm);");
    expect(ruleWith(":where(.r4-app, .r4-app-gate) :where(button, input, select, textarea)")).toContain("font: inherit;");
  });

  test.each([
    ".r4-app-new",
    ".r4-app-signin",
    ".r4-app .r4-composer-send:not(:disabled)",
    ".r4-app .r4-workflow-workbench button.r4-workflow-primary",
    ".r4-app .r4-ms-primary",
  ])("primary: %s", (selector) => {
    expect(ruleWith(selector)).toContain("background: var(--r4-app-primary);");
    expect(ruleWith(selector)).toBe(ruleWith(".r4-app-new"));
  });

  test.each([".r4-app-stop", ".r4-session-ask-confirm", ".r4-app .r4-workflow-workbench button.r4-workflow-danger"])("danger: %s", (selector) => {
    expect(ruleWith(selector)).toContain("border: 1px solid var(--r4-error);");
    expect(ruleWith(selector)).toBe(ruleWith(".r4-app-stop"));
  });

  test("Workflows, Media review and Model Services keep no button look of their own", () => {
    const pages = read("src", "workflows", "workflows.css") + read("src", "models", "model-services.css");
    const looks = rules(pages).filter(
      (match) => /button|r4-ms-refresh|r4-ms-primary|r4-workflow-primary|r4-workflow-danger/.test(match[1]!) && !/r4-ms-row-select/.test(match[1]!),
    );
    for (const look of looks) {
      expect(look[2], look[1]!.trim()).not.toMatch(/(^|\s)(background|border|border-color|border-radius|color)\s*:/);
    }
  });
});
