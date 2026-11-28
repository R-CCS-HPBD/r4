/**
 * Lane UX-S7 (task ux-s7-05): the glyph-width check. Every glyph the
 * console draws is measured in a real terminal emulator (@xterm/headless):
 * it must move the cursor by exactly one cell.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { Terminal } from "@xterm/headless";
import { MARK, SPINNER_FRAMES, STATE_GLYPHS, STATE_GLYPHS_ASCII } from "../../../r4-console-core/src/render/index";
import { MENU_POINTER, MENU_POINTER_ASCII } from "../../src/shell2/menu/render";
import { consoleGlyphs, nonAscii, wideGlyphs } from "../../src/shell2/settings/glyph-width";

const ALL = [
  ...Object.values(STATE_GLYPHS),
  ...Object.values(STATE_GLYPHS_ASCII),
  ...SPINNER_FRAMES,
  ...Object.values(MARK),
  MENU_POINTER,
  MENU_POINTER_ASCII,
];

/** Cells the cursor moves when `glyph` is written at column 0. */
async function measured(glyphs: readonly string[]): Promise<Map<string, number>> {
  const term = new Terminal({ cols: 20, rows: 2, allowProposedApi: true });
  const widths = new Map<string, number>();
  for (const glyph of glyphs) {
    await new Promise<void>((done) => term.write(`\x1b[H\x1b[2J${glyph}`, done));
    widths.set(glyph, term.buffer.active.cursorX);
  }
  term.dispose();
  return widths;
}

describe("consoleGlyphs (ux-s7-05)", () => {
  test("every table, de-duplicated, first occurrence kept", () => {
    const got = consoleGlyphs();
    expect(got).toEqual([...new Set(ALL)]);
    expect(new Set(got).size).toBe(got.length);
  });

  test("starts with the state table in its own order", () => {
    expect(consoleGlyphs().slice(0, 8)).toEqual(Object.values(STATE_GLYPHS));
  });

  test("holds the marks and both menu pointers", () => {
    const got = consoleGlyphs();
    for (const mark of Object.values(MARK)) expect(got).toContain(mark);
    expect(got).toContain(MENU_POINTER);
    expect(got).toContain(MENU_POINTER_ASCII);
  });
});

describe("wideGlyphs (ux-s7-05)", () => {
  test("the glyphs whose width is not 1, in order, each once", () => {
    const width: Record<string, number> = { a: 1, b: 2, c: 0, d: 1 };
    expect(wideGlyphs(["a", "b", "c", "d", "b"], (g) => width[g] ?? 1)).toEqual(["b", "c"]);
    expect(wideGlyphs(["a", "d"], (g) => width[g] ?? 1)).toEqual([]);
    expect(wideGlyphs([], () => 2)).toEqual([]);
  });
});

describe("nonAscii (ux-s7-05)", () => {
  test("anything but one printable ASCII character", () => {
    expect(nonAscii(["+", "✓", "ab", " ", "~", "!", "✓", ""])).toEqual(["✓", "ab", " ", ""]);
  });

  test("the ASCII state set is ASCII", () => {
    expect(nonAscii(Object.values(STATE_GLYPHS_ASCII))).toEqual([]);
    expect(nonAscii([MENU_POINTER_ASCII])).toEqual([]);
  });
});

describe("the glyph-width check in a terminal emulator (ux-s7-05)", () => {
  let widths = new Map<string, number>();
  beforeAll(async () => {
    widths = await measured(ALL);
  });

  test("every glyph of the console is one cell", () => {
    expect(wideGlyphs(consoleGlyphs(), (g) => widths.get(g) ?? -1)).toEqual([]);
  });

  test("the measure sees a wide glyph (the check can fail)", async () => {
    const wide = await measured(["界"]);
    expect(wideGlyphs(["界"], (g) => wide.get(g) ?? -1)).toEqual(["界"]);
  });
});
