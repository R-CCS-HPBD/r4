/**
 * Text goldens of `renderLines` (plan section 6, acceptance layer 2): the
 * mockup states of sections 2.3 and 2.4 at 80, 120 and 180 columns, with a
 * frozen clock and spinner. The files are renderer-independent: the web's
 * component tests read the same ones.
 *
 * `tests/golden/thread/<state>.<width>.txt` holds the rows as returned;
 * `<state>.<width>x<height>.txt` holds the five states of section 2.3 at the
 * PTY screen sizes. Rewrite them with `R4_UPDATE_GOLDENS=1 bun test`, then
 * read the diff: a golden is a claim about what the user sees.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { renderText } from "../../src/render";
import { GOLDEN, SCREENS, SCREEN_STATES, WIDTHS, idleNewBrand } from "./fixtures";

const DIR = resolve(import.meta.dir, "..", "golden", "thread");
const UPDATE = process.env.R4_UPDATE_GOLDENS === "1";

function check(name: string, text: string): void {
  const path = join(DIR, name);
  if (UPDATE) writeFileSync(path, text);
  expect(existsSync(path)).toBe(true);
  expect(text).toBe(readFileSync(path, "utf8"));
}

const cases: [string, string, number, number | undefined][] = [
  ...Object.keys(GOLDEN).flatMap((state) =>
    WIDTHS.map((width): [string, string, number, undefined] => [`${state}.${width}.txt`, state, width, undefined]),
  ),
  ...SCREEN_STATES.flatMap((state) =>
    SCREENS.map(([width, height]): [string, string, number, number] => [`${state}.${width}x${height}.txt`, state, width, height]),
  ),
];

/** The branded idle screen (shell2's welcome with the R4 logo). Not in
 * GOLDEN: it brings its own height, which the logo's budget needs, and the
 * web never sets `ui.brand`. */
const brandText = (width: number, ascii = false) => (): string => {
  const { view, ui } = idleNewBrand(ascii ? { ascii: true } : {});
  return renderText(view, width, ui);
};
const extras: [string, () => string][] = [
  ...WIDTHS.map((width): [string, () => string] => [`idle-new-brand.${width}.txt`, brandText(width)]),
  ["idle-new-brand-ascii.80.txt", brandText(80, true)],
];

describe("thread goldens", () => {
  test.each(cases)("%s", (name, state, width, height) => {
    const { view, ui } = (GOLDEN[state] as (typeof GOLDEN)[string])();
    check(name, renderText(view, width, { ...ui, height }));
  });

  test.each(extras)("%s", (name, text) => {
    check(name, text());
  });

  test("every golden file belongs to a case", () => {
    const expected = [...cases.map(([name]) => name), ...extras.map(([name]) => name)].sort();
    expect(readdirSync(DIR).sort()).toEqual(expected);
  });

  test("a sized golden has exactly the rows of its screen", () => {
    for (const state of SCREEN_STATES) {
      for (const [width, height] of SCREENS) {
        const text = readFileSync(join(DIR, `${state}.${width}x${height}.txt`), "utf8");
        expect(text.split("\n").length - 1).toBe(height);
      }
    }
  });
});
