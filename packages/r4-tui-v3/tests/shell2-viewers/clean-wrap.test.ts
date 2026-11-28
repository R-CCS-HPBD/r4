/** Lane UX-S6b: what a viewer may paint (`clean.ts`) and the column cut (`wrap.ts`). */

import { describe, expect, test } from "bun:test";
import { cleanText, terminalText } from "../../src/shell2/viewers/clean";
import { splitColumns, wrapColumns } from "../../src/shell2/viewers/wrap";

/** No ESC, no C1, no control but the newline. */
const CONTROLS = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/;

describe("cleanText", () => {
  test("plain text passes unchanged", () => {
    expect(cleanText("epoch 3/10  loss 0.412\nnext")).toBe("epoch 3/10  loss 0.412\nnext");
  });

  test("an OSC 52 clipboard write and a window title leave nothing behind", () => {
    expect(cleanText("a\x1b]52;c;ZXZpbA==\x07b")).toBe("ab");
    expect(cleanText("a\x1b]0;owned\x1b\\b")).toBe("ab");
    expect(cleanText("a\x9d0;owned\x9cb")).toBe("ab");
  });

  test("an unterminated string sequence swallows the rest, not the screen", () => {
    expect(cleanText("ok\x1b]52;c;ZXZp")).toBe("ok");
  });

  test("CSI sequences go, colours and cursor moves alike", () => {
    expect(cleanText("\x1b[31mred\x1b[0m \x1b[2J\x1b[1;1Hhome \x9b2Kx")).toBe("red home x");
  });

  test("DCS, APC and two-character ESC sequences go", () => {
    expect(cleanText("a\x1bPq#0;2;0;0;0\x1b\\b\x1b_payload\x1b\\c\x1bcd\x1b(Be")).toBe("abcde");
  });

  test("lone controls become visible pictures; tabs become blanks; CR is a newline", () => {
    expect(cleanText("bell\x07 nul\x00 tab\tend")).toBe("bell␇ nul␀ tab    end");
    expect(cleanText("a\r\nb\rc")).toBe("a\nb\nc");
    expect(cleanText("lone \x1b")).toBe("lone ");
  });

  test("whatever the input, no control but the newline survives", () => {
    let input = "";
    for (let code = 0; code < 0xa0; code += 1) input += `${String.fromCharCode(code)}x`;
    expect(CONTROLS.test(cleanText(input))).toBe(false);
    expect(CONTROLS.test(terminalText(input))).toBe(false);
  });
});

describe("terminalText", () => {
  test("a carriage return redraws the line from the left", () => {
    expect(terminalText("progress 10%\rprogress 55%\rprogress 100%\ndone")).toBe("progress 100%\ndone");
    expect(terminalText("abcdef\rXY")).toBe("XYcdef");
  });

  test("CRLF is a newline, not a redraw", () => {
    expect(terminalText("one\r\ntwo\r\n")).toBe("one\ntwo\n");
  });

  test("escape sequences go before the redraw", () => {
    expect(terminalText("\x1b[2K\rstep 1\r\x1b[32mstep 2\x1b[0m")).toBe("step 2");
  });

  test("review: the redraw counts display columns, not UTF-16 units", () => {
    // Two narrow characters paint over one wide one: the terminal keeps 本語.
    expect(terminalText("日本語\rab")).toBe("ab本語");
    // An emoji is never split into a lone surrogate.
    const shown = terminalText("😀x\ra");
    expect(shown.isWellFormed()).toBe(true);
    expect(shown).toBe("a x");
    // A narrow character over half of a wide one leaves a blank for the other half.
    expect(terminalText("日本\ra")).toBe("a 本");
  });
});

describe("wrapColumns and splitColumns", () => {
  test("a short line is one row; the empty line is one empty row", () => {
    expect(wrapColumns("abc", 5)).toEqual(["abc"]);
    expect(wrapColumns("", 5)).toEqual([""]);
  });

  test("a long line is cut by columns and nothing is lost", () => {
    expect(wrapColumns("abcdefg", 3)).toEqual(["abc", "def", "g"]);
    expect(wrapColumns("日本語x", 4)).toEqual(["日本", "語x"]);
  });

  test("a character wider than the width goes alone", () => {
    expect(wrapColumns("日本", 1)).toEqual(["日", "本"]);
    expect(splitColumns("abc", 0)).toEqual(["a", "bc"]);
  });

  test("splitColumns gives the head and the rest", () => {
    expect(splitColumns("abcdef", 4)).toEqual(["abcd", "ef"]);
    expect(splitColumns("", 4)).toEqual(["", ""]);
    expect(splitColumns("ab", 9)).toEqual(["ab", ""]);
  });
});
