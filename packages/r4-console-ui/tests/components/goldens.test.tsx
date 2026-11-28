/**
 * Plan section 6, layer 4 ("Vitest component tests on the shared goldens")
 * and the UX-W1 acceptance: the five states of section 2.3 (idle,
 * streaming, approval, background work with children, error) drawn by
 * RowsView in the DOM read exactly as the core's text goldens
 * (`packages/r4-console-core/tests/golden/thread`), at 80, 120 and 180
 * columns and at the PTY screen sizes. Every other golden state is checked
 * too. The core renders; this package only puts its rows in the DOM.
 */

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { RowsView } from "../../src/components/RowsView";
import { renderLines } from "../../src/core";
import { GOLDEN, SCREENS, SCREEN_STATES, WIDTHS } from "../../../r4-console-core/tests/render/fixtures";
import { all, cleanup, mount } from "../dom";

afterEach(cleanup);

const DIR = resolve(__dirname, "..", "..", "..", "r4-console-core", "tests", "golden", "thread");

function domText(state: string, width: number, height?: number): string {
  const fixture = (GOLDEN[state] as (typeof GOLDEN)[string])();
  const rows = renderLines(fixture.view, width, { ...fixture.ui, height });
  const { container, unmount } = mount(<RowsView rows={rows} label="Screen" />);
  const lines = all(container, "[data-row]").map((el) => (el.textContent ?? "").trimEnd());
  unmount();
  return `${lines.join("\n")}\n`;
}

function golden(name: string): string {
  return readFileSync(join(DIR, name), "utf8");
}

describe("the five states of plan section 2.3", () => {
  test("are the five the core keeps at screen sizes", () => {
    expect(SCREEN_STATES).toEqual(["idle-new", "streaming", "approval", "background", "error"]);
  });

  const widthCases = SCREEN_STATES.flatMap((state) => WIDTHS.map((width): [string, number] => [state, width]));
  test.each(widthCases)("%s at %i columns", (state, width) => {
    expect(domText(state, width)).toBe(golden(`${state}.${width}.txt`));
  });

  const screenCases = SCREEN_STATES.flatMap((state) =>
    SCREENS.map(([width, height]): [string, number, number] => [state, width, height]),
  );
  test.each(screenCases)("%s at %ix%i", (state, width, height) => {
    expect(domText(state, width, height)).toBe(golden(`${state}.${width}x${height}.txt`));
  });
});

describe("every other golden state", () => {
  const others = Object.keys(GOLDEN).filter((state) => !SCREEN_STATES.includes(state));
  const cases = others.flatMap((state) => WIDTHS.map((width): [string, number] => [state, width]));
  test.each(cases)("%s at %i columns", (state, width) => {
    expect(domText(state, width)).toBe(golden(`${state}.${width}.txt`));
  });
});
