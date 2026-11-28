/** Lane UX-S6b, task ux-s6b-01: the text body (file, log, terminal). */

import { describe, expect, test } from "bun:test";
import { type Line, rowText } from "../../../r4-console-core/src/render/index";
import { textLines } from "../../src/shell2/viewers/render-text";

const texts = (lines: readonly Line[]): string[] => lines.map((line) => line.spans.map((s) => s.text).join(""));

describe("textLines", () => {
  test("empty text has no line; one trailing newline is not a line", () => {
    expect(textLines("", 20)).toEqual([]);
    expect(texts(textLines("a\n", 20))).toEqual(["a"]);
    expect(texts(textLines("a\n\n", 20))).toEqual(["a", ""]);
  });

  test("short lines are one unstyled span each; an empty line has no span", () => {
    expect(textLines("one\n\ntwo", 20)).toEqual([{ spans: [{ text: "one" }] }, { spans: [] }, { spans: [{ text: "two" }] }]);
  });

  test("a long line wraps: the first row full width, the rest under the dim mark", () => {
    const lines = textLines("abcdefghij", 4);
    expect(lines).toEqual([
      { spans: [{ text: "abcd" }] },
      { spans: [{ text: "↪ ", style: "dim" }, { text: "ef" }] },
      { spans: [{ text: "↪ ", style: "dim" }, { text: "gh" }] },
      { spans: [{ text: "↪ ", style: "dim" }, { text: "ij" }] },
    ]);
  });

  test("nothing is clipped: every character is on some row, in order", () => {
    const source = "x".repeat(53) + " tail";
    const joined = texts(textLines(source, 10))
      .map((row, index) => (index === 0 ? row : row.slice(2)))
      .join("");
    expect(joined).toBe(source);
  });

  test("wide characters never straddle the width", () => {
    const lines = textLines("日本語のテキスト", 5);
    for (const line of lines) expect(rowText(line).length).toBeLessThanOrEqual(5);
    expect(texts(lines)[0]).toBe("日本");
  });

  test("numbers: a dim gutter padded to the digits of the line count", () => {
    const source = Array.from({ length: 10 }, (_, i) => `l${i + 1}`).join("\n");
    const lines = textLines(source, 20, { numbers: true });
    expect(lines).toHaveLength(10);
    expect(lines[0]).toEqual({ spans: [{ text: " 1 ", style: "dim" }, { text: "l1" }] });
    expect(lines[9]).toEqual({ spans: [{ text: "10 ", style: "dim" }, { text: "l10" }] });
  });

  test("numbers: an empty line keeps its number; a wrapped line continues under the mark", () => {
    const lines = textLines("abcdefgh\n", 6, { numbers: true });
    expect(lines).toEqual([
      { spans: [{ text: "1 ", style: "dim" }, { text: "abcd" }] },
      { spans: [{ text: "↪ ", style: "dim" }, { text: "efgh" }] },
    ]);
    expect(textLines("a\n\nb", 6, { numbers: true })[1]).toEqual({ spans: [{ text: "2 ", style: "dim" }] });
  });

  test("a width below the gutter still shows every character", () => {
    const lines = textLines("abc", 1, { numbers: true });
    expect(texts(lines).join("|")).toBe("1 a|↪ b|↪ c");
    expect(texts(textLines("abc", 0))).toEqual(["a", "↪ b", "↪ c"]);
  });
});
