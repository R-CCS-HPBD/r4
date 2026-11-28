/** The glyph tables: one source for all clients, one column per glyph. */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { displayWidth, pureDisplayWidth } from "../../src/lib/markdown-wrap";
import {
  MARK,
  SPINNER_FRAMES,
  STATE_GLYPHS,
  STATE_GLYPHS_ASCII,
  blockStateKey,
  stateGlyph,
  taskStateKey,
  turnStatusKey,
} from "../../src/render";

const TOKENS = resolve(import.meta.dir, "..", "..", "..", "r4-design", "tokens.json");

describe("glyph tables", () => {
  test("the core tables equal the design tokens", () => {
    const tokens = JSON.parse(readFileSync(TOKENS, "utf8"));
    expect(tokens.glyph.state).toEqual(STATE_GLYPHS);
    expect(tokens.glyph.stateAscii).toEqual(STATE_GLYPHS_ASCII);
    expect(tokens.glyph.spinner).toEqual([...SPINNER_FRAMES]);
  });

  test("the plan's sets: unicode and `* ? + x ! # o`", () => {
    const keys = ["running", "needsYou", "done", "failed", "blocked", "stopped", "waiting"] as const;
    expect(keys.map((key) => STATE_GLYPHS[key]).join(" ")).toBe("⠋ ? ✓ ✗ ⊘ ■ ◦");
    expect(keys.map((key) => STATE_GLYPHS_ASCII[key]).join(" ")).toBe("* ? + x ! # o");
    expect(STATE_GLYPHS.runningStatic).toBe("●");
  });

  test("every glyph paints one column, with and without the host width function", () => {
    const all = [...Object.values(STATE_GLYPHS), ...Object.values(STATE_GLYPHS_ASCII), ...SPINNER_FRAMES, ...Object.values(MARK)];
    for (const glyph of all) {
      expect([glyph, displayWidth(glyph)]).toEqual([glyph, 1]);
      expect([glyph, pureDisplayWidth(glyph)]).toEqual([glyph, 1]);
    }
  });

  test("every state has its own shape in both sets", () => {
    for (const table of [STATE_GLYPHS, STATE_GLYPHS_ASCII]) {
      const { runningStatic: _static, ...states } = table;
      expect(new Set(Object.values(states)).size).toBe(7);
    }
  });

  test("the spinner frame, reduced motion and the ASCII set", () => {
    expect(stateGlyph("running")).toBe("⠋");
    expect(stateGlyph("running", { spinnerFrame: 3 })).toBe("⠸");
    expect(stateGlyph("running", { spinnerFrame: 13 })).toBe("⠸");
    expect(stateGlyph("running", { spinnerFrame: 3, reducedMotion: true })).toBe("●");
    expect(stateGlyph("running", { spinnerFrame: 3, ascii: true })).toBe("*");
    expect(stateGlyph("failed", { ascii: true })).toBe("x");
    expect(stateGlyph("blocked")).toBe("⊘");
  });

  test("block, task and turn states map to one key each", () => {
    expect(["running", "ok", "failed", "blocked", "waiting", "stopped"].map(blockStateKey)).toEqual([
      "running", "done", "failed", "blocked", "needsYou", "stopped",
    ]);
    expect(["queued", "running", "waiting", "sleeping", "done", "failed", "stopped"].map(taskStateKey)).toEqual([
      "waiting", "running", "needsYou", "waiting", "done", "failed", "stopped",
    ]);
    expect(["running", "done", "failed", "stopped"].map(turnStatusKey)).toEqual(["running", "done", "failed", "stopped"]);
    expect(blockStateKey("__proto__")).toBe("waiting");
  });
});
