/**
 * displayWidth after the move to the core (UX-C1): under bun it is still the
 * host's Bun.stringWidth; without a host function (a browser) the pure
 * fallback has to count the same columns, or the shared text goldens of the
 * TUI and the web would wrap differently.
 */

import { describe, expect, test } from "bun:test";

import { displayWidth, pureDisplayWidth, sliceColumns, wrapProseLine } from "../../src/lib/markdown-wrap";
import { pickOne, rng } from "./helpers";

/** Glyphs the console prints (plan section 2.5) and the text users write. */
const GLYPHS = Array.from("⠋?✓✗⊘■◦●⤷▶▣↻☑▤∴┄└│┌┐┘├┤┬┴┼─›▌↪•·…—→←↓↑✎©™½αΩ+*!#");
const SAMPLES = [
  "",
  "plain ascii",
  "café",
  "café",
  "日本語のテキスト",
  "ｶﾀｶﾅ",
  "ＡＢＣ１２３",
  "한국어",
  "、。「」ー",
  "　",
  "𠮷野家",
  "👍",
  "👍🏽",
  "👨‍👩‍👧",
  "🇯🇵",
  "✅ done ⭐",
  "❤",
  "❤️",
  "▶️",
  "1️⃣",
  "zero​width‍join",
  "soft­hyphen",
  "\u001b[31mred\u001b[0m and \u001b[1;32mgreen\u001b[0m",
  "\u001b[38;2;1;2;3mrgb\u001b[0m",
  "\u001b[2K\u001b[1Ghello",
  "\u001b[?25lcursor off",
  "\u001b]8;;https://example.org/a\u0007link\u001b]8;;\u0007",
  "\u001b]8;;https://example.org/a\u001b\\link\u001b]8;;\u001b\\",
  "\u{17000}\u{18800}\u{18D00}",
  "\u{1B000}\u{1B150}\u{1B170}",
  "\uFE10\uFE19\uFE50\uFE6B",
  "\u{1F200}\u{1F202}\u{1F250}",
  "\u2329x\u232A \uA960",
  "✓ read_file data/picks.csv · 40 lines · 0.9s",
  "⤷ reviewer ✓ 41s · 7 tools — \"residuals look gaussian\"",
];

/** Code points where the two disagree and the fallback is left as it is.
 * Bun 1.3.14 counts three Indic signs as zero columns; the others were
 * assigned in Unicode 16 and 17, which the engine's property tables know
 * and the table behind Bun.stringWidth does not yet (it says one column for
 * a wide ideograph or emoji). An entry that starts to agree stays harmless. */
const KNOWN_SKEW = new Set([
  ...[0x980, 0xc80, 0xd3a],
  ...[0x31e4, 0x31e5, 0x16ff4, 0x16ff5, 0x16ff6, 0x18cff],
  ...Array.from({ length: 8 }, (_, i) => 0x187f8 + i),
  ...[0x1f6d8, 0x1fa89, 0x1fa8a, 0x1fa8e, 0x1fa8f, 0x1fabe, 0x1fac6, 0x1fac8, 0x1facd, 0x1fadc, 0x1fadf, 0x1fae9, 0x1faea, 0x1faef],
]);

describe("displayWidth", () => {
  test("under bun it is the host's width function", () => {
    for (const text of SAMPLES) expect(displayWidth(text)).toBe(Bun.stringWidth(text));
  });

  test.each(SAMPLES)("the pure fallback agrees with the host on %j", (text) => {
    expect(pureDisplayWidth(text)).toBe(Bun.stringWidth(text));
  });

  test("the pure fallback agrees on every console glyph", () => {
    const off = GLYPHS.filter((glyph) => pureDisplayWidth(glyph) !== Bun.stringWidth(glyph));
    expect(off).toEqual([]);
  });

  test("the pure fallback agrees on random mixes of the samples", () => {
    const rand = rng(7);
    for (let i = 0; i < 300; i += 1) {
      const text = Array.from({ length: 1 + Math.floor(rand() * 6) }, () => pickOne(rand, [...SAMPLES, ...GLYPHS])).join(" ");
      expect([text, pureDisplayWidth(text)]).toEqual([text, Bun.stringWidth(text)]);
    }
  });

  // The limit of the claim (README, "Moved libs"): a mark with no base, and
  // a code point Unicode has not assigned, are outside the repertoire.
  test("the pure fallback agrees on every assigned, printable code point", () => {
    const printable = /^[^\p{Cn}\p{Co}\p{Cs}\p{M}\p{Lm}\p{Cc}\p{Cf}]$/u;
    const off: string[] = [];
    for (let cp = 0x20; cp <= 0x2ffff; cp += 1) {
      const ch = String.fromCodePoint(cp);
      if (!printable.test(ch) || KNOWN_SKEW.has(cp)) continue;
      if (pureDisplayWidth(ch) !== Bun.stringWidth(ch)) off.push(cp.toString(16));
    }
    expect(off).toEqual([]);
  });

  test("the moved wrap helpers still measure in columns", () => {
    expect(sliceColumns("日本語abc", 5)).toBe("日本");
    const rows = wrapProseLine("- 日本語のテキスト and some latin words to wrap", 16);
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) expect(displayWidth(row)).toBeLessThanOrEqual(16);
  });
});
