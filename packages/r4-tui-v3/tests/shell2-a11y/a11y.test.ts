/**
 * Lane UX-S7: the accessibility settings, from the command line and the
 * environment, and where shell2 reads them (the screen's glyph options,
 * the thread styles' colour).
 */

import { afterEach, describe, expect, test } from "bun:test";
import { STATE_GLYPHS, renderLines, rowText } from "../../../r4-console-core/src/render/index";
import { approval } from "../../../r4-console-core/tests/render/fixtures";
import { DEFAULT_A11Y, activeA11y, activeGlyphOptions, glyphOptionsOf, resolveA11y, setActiveA11y } from "../../src/shell2/settings";
import { threadUi } from "../../src/shell2/state/screen";
import { initialNav } from "../../src/shell2/state/nav";
import { rowStyledText } from "../../src/shell2/thread/styles";

afterEach(() => setActiveA11y());

describe("resolveA11y", () => {
  test("nothing asked: the defaults", () => {
    expect(resolveA11y([], {})).toEqual({ ...DEFAULT_A11Y });
    expect(DEFAULT_A11Y).toEqual({ plain: false, color: true, ascii: false, reducedMotion: false, mouse: true });
  });

  test("NO_COLOR: any non-empty value turns colour off and the ASCII set on", () => {
    for (const value of ["1", "0", "false", "yes"]) {
      const got = resolveA11y([], { NO_COLOR: value });
      expect(got.color).toBe(false);
      expect(got.ascii).toBe(true);
    }
    expect(resolveA11y([], { NO_COLOR: "" }).color).toBe(true);
    expect(resolveA11y(["--no-color"], {}).color).toBe(false);
  });

  test("--plain and R4_TUI_PLAIN: plain mode, which never spins", () => {
    expect(resolveA11y(["--plain"], {})).toMatchObject({ plain: true, reducedMotion: true, color: true });
    expect(resolveA11y([], { R4_TUI_PLAIN: " Yes " }).plain).toBe(true);
    expect(resolveA11y([], { R4_TUI_PLAIN: "2" }).plain).toBe(false);
  });

  test("ASCII and reduced motion, alone", () => {
    expect(resolveA11y(["--ascii"], {})).toMatchObject({ ascii: true, color: true, reducedMotion: false });
    expect(resolveA11y([], { R4_TUI_ASCII: "on" }).ascii).toBe(true);
    expect(resolveA11y(["--reduced-motion"], {})).toMatchObject({ reducedMotion: true, ascii: false, plain: false });
    expect(resolveA11y([], { R4_TUI_REDUCED_MOTION: "TRUE" }).reducedMotion).toBe(true);
  });

  test("the mouse: off by --no-mouse or R4_TUI_MOUSE=off, on otherwise", () => {
    expect(resolveA11y(["--no-mouse"], {}).mouse).toBe(false);
    for (const value of ["off", "OFF", "0", "false", "no"]) expect(resolveA11y([], { R4_TUI_MOUSE: value }).mouse).toBe(false);
    for (const value of ["on", "1", "", "maybe"]) expect(resolveA11y([], { R4_TUI_MOUSE: value }).mouse).toBe(true);
  });
});

describe("the active settings", () => {
  test("default: nothing new reaches the renderer", () => {
    expect(activeA11y()).toEqual({ ...DEFAULT_A11Y });
    expect(activeGlyphOptions()).toEqual({});
    expect(glyphOptionsOf({ ...DEFAULT_A11Y, ascii: true, reducedMotion: true })).toEqual({ ascii: true, reducedMotion: true });
  });

  test("set, then restored", () => {
    setActiveA11y({ ...DEFAULT_A11Y, ascii: true });
    expect(activeGlyphOptions()).toEqual({ ascii: true });
    setActiveA11y();
    expect(activeA11y().ascii).toBe(false);
  });
});

function screenInput(fixture = approval()) {
  return {
    view: fixture.view,
    width: 80,
    height: 24,
    now: fixture.ui.now ?? 0,
    spinnerFrame: 3,
    nav: initialNav(),
    queued: [],
    exceptions: [],
  };
}

describe("the screen reads the glyph options", () => {
  test("default: no glyph option in the thread UI (the goldens hold)", () => {
    const ui = threadUi(screenInput());
    expect(ui.ascii).toBeUndefined();
    expect(ui.reducedMotion).toBeUndefined();
  });

  test("ASCII on: the rows carry the ASCII set", () => {
    setActiveA11y({ ...DEFAULT_A11Y, ascii: true, color: false });
    const input = screenInput();
    const ui = threadUi(input);
    expect(ui.ascii).toBe(true);
    const text = renderLines(input.view, 80, ui).map(rowText).join("\n");
    expect(text).not.toContain(STATE_GLYPHS.done);
    expect(text).toContain("+ read_file");
  });

  test("reduced motion: the static running mark", () => {
    setActiveA11y({ ...DEFAULT_A11Y, reducedMotion: true });
    expect(threadUi(screenInput()).reducedMotion).toBe(true);
  });
});

describe("the thread styles under NO_COLOR", () => {
  const row = { spans: [{ text: "done", style: "done" as const }, { text: " bold", style: "bold" as const }] };

  test("default: every chunk has a colour", () => {
    expect(rowStyledText(row).chunks.every((chunk) => chunk.fg !== undefined)).toBe(true);
  });

  test("no colour: no chunk has one, the attributes stay", () => {
    setActiveA11y({ ...DEFAULT_A11Y, color: false, ascii: true });
    const chunks = rowStyledText(row).chunks;
    expect(chunks.map((chunk) => chunk.text)).toEqual(["done", " bold"]);
    expect(chunks.every((chunk) => chunk.fg === undefined)).toBe(true);
    expect(chunks[1]?.attributes ?? 0).not.toBe(0);
  });
});
