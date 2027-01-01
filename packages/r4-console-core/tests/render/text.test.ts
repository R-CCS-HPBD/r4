/** Numbers, spans, inline markdown and block markdown. */

import { describe, expect, test } from "bun:test";

import { displayWidth } from "../../src/lib/markdown-wrap";
import {
  type Line,
  type Span,
  fenceSegments,
  formatAgo,
  formatClock,
  formatCost,
  formatElapsed,
  formatLiveElapsed,
  formatTokens,
  justify,
  linesText,
  markdownLines,
  parseInline,
  plainInline,
  sliceSpans,
  softWrap,
  spansText,
  spansWidth,
  truncateSpans,
  wrapSpans,
  wrapUnder,
} from "../../src/render";

const text = (rows: Line[]) => linesText(rows);

describe("format", () => {
  test("a finished duration", () => {
    expect([0, 240, 900, 6_740, 9_990].map(formatElapsed)).toEqual(["0.0s", "0.2s", "0.9s", "6.7s", "9.9s"]);
    expect([10_000, 41_400, 59_600].map(formatElapsed)).toEqual(["10s", "41s", "1m"]);
    expect([100_000, 192_000, 840_000, 7_200_000, 7_500_000].map(formatElapsed)).toEqual(["1m40s", "3m12s", "14m", "2h", "2h05m"]);
    expect([-5, Number.NaN].map(formatElapsed)).toEqual(["0.0s", "0.0s"]);
  });

  test("a running clock moves once a second", () => {
    expect([0, 999, 3_999, 7_000, 61_000, 192_900].map(formatLiveElapsed)).toEqual(["0s", "0s", "3s", "7s", "1m01s", "3m12s"]);
  });

  test("tokens, cost, clock, ago", () => {
    expect([850, 4_100, 23_000, 1_200_000].map(formatTokens)).toEqual(["850 tok", "4.1k tok", "23.0k tok", "1.2M tok"]);
    expect([0.012, 0.5, 1.5].map(formatCost)).toEqual(["$0.012", "$0.500", "$1.50"]);
    const at = Date.UTC(2026, 10, 24, 23, 30);
    expect([formatClock(at), formatClock(at, 540), formatClock(at, -120)]).toEqual(["23:30", "08:30", "21:30"]);
    expect([20_000, 300_000, 7_200_000, 4 * 86_400_000].map(formatAgo)).toEqual(["just now", "5m ago", "2h ago", "4d ago"]);
  });
});

describe("spans", () => {
  const spans: Span[] = [{ text: "read_file ", style: "bold" }, { text: "data/picks.csv" }];

  test("a cut ends in the ellipsis and keeps the styles", () => {
    expect(truncateSpans(spans, 40)).toEqual(spans);
    const cut = truncateSpans(spans, 15);
    expect(spansText(cut)).toBe("read_file data…");
    expect(cut[0]).toEqual({ text: "read_file ", style: "bold" });
    expect(spansWidth(cut)).toBe(15);
    expect(truncateSpans(spans, 0)).toEqual([]);
  });

  test("a cut never doubles an ellipsis or leaves a blank before it", () => {
    expect(spansText(truncateSpans([{ text: "reading… the file" }], 9))).toBe("reading…");
    expect(spansText(truncateSpans([{ text: "read " }, { text: " … " }, { text: "the file" }], 8))).toBe("read…");
    expect(spansText(truncateSpans([{ text: "fit the residuals" }], 5))).toBe("fit…");
  });

  test("a wide character is never split by a cut", () => {
    const cut = truncateSpans([{ text: "残差の当てはめ結果" }], 8);
    expect(spansText(cut)).toBe("残差の…");
    expect(spansWidth(cut)).toBeLessThanOrEqual(8);
  });

  test("justify ends the right side at the width and cuts the left side first", () => {
    const right: Span[] = [{ text: "1 running · 1 needs you" }];
    expect(spansText(justify([{ text: " example" }], right, 40))).toBe(` example${" ".repeat(9)}1 running · 1 needs you`);
    const tight = spansText(justify([{ text: " example · a long session title" }], right, 34));
    expect(tight).toBe(" example…  1 running · 1 needs you");
    expect(displayWidth(tight)).toBe(34);
    expect(spansText(justify([{ text: "left" }], [], 10))).toBe("left");
  });

  test("sliceSpans cuts by offsets of the joined text", () => {
    expect(sliceSpans(spans, 5, 14)).toEqual([{ text: "file ", style: "bold" }, { text: "data" }]);
    expect(sliceSpans(spans, 10, 10)).toEqual([]);
  });
});

describe("inline markdown", () => {
  test("bold, code, link and emphasis are attributes; the markers are gone", () => {
    const spans = parseInline("rms = **0.213 s** in `fit.py`, see [ak135](https://example.org/ak135) for *details*.");
    // 2026-12-24 (parity row G02): the address is on screen after its label.
    expect(spansText(spans)).toBe("rms = 0.213 s in fit.py, see ak135 (https://example.org/ak135) for details.");
    expect(spans.filter((s) => s.style)).toEqual([
      { text: "0.213 s", style: "bold" },
      { text: "fit.py", style: "code" },
      { text: "ak135", style: "link", href: "https://example.org/ak135" },
      { text: "https://example.org/ak135", style: "dim", href: "https://example.org/ak135" },
      { text: "details", style: "italic" },
    ]);
  });

  test("underscores, a citation and loose stars stay text", () => {
    for (const source of ["read_file and write_file", "over 40 picks [S1].", "2 * 3 * 4", "a ** b"]) {
      expect(parseInline(source)).toEqual([{ text: source }]);
    }
    expect(plainInline("**param**")).toBe("param");
  });

  test("a wrap keeps every character and the style across the break", () => {
    const spans = parseInline("The linear fit gives **rms = 0.213 s over 40 picks** and nothing else of note.");
    const rows = wrapSpans(spans, 30);
    expect(rows.length).toBeGreaterThan(2);
    for (const row of rows) expect(spansWidth(row)).toBeLessThanOrEqual(30);
    expect(rows.map(spansText).join(" ")).toBe(spansText(spans));
    const bold = rows.flatMap((row) => row.filter((s) => s.style === "bold")).map((s) => s.text);
    expect(bold.join(" ")).toBe("rms = 0.213 s over 40 picks");
  });

  test("CJK prose wraps between wide characters and keeps its text", () => {
    const source = "残差の線形当てはめの結果は四十個の読み取り値に対して良好でした。";
    const rows = wrapSpans(parseInline(source), 20);
    for (const row of rows) expect(spansWidth(row)).toBeLessThanOrEqual(20);
    expect(rows.map(spansText).join("")).toBe(source);
  });

  test("wrapUnder hangs the rows under the first", () => {
    const rows = wrapUnder([{ text: "no station is more than 3 sigma away from the fit" }], 24, { text: "• " });
    expect(text(rows)).toEqual(["• no station is more", "  than 3 sigma away from", "  the fit"]);
  });
});

describe("block markdown", () => {
  const widths = { prose: 40, full: 40 };

  test("a heading is bold without the marks; a list uses the bullet", () => {
    const rows = markdownLines("## Fit result\n- residuals look gaussian\n1. first\n> quoted", widths);
    expect(text(rows)).toEqual(["Fit result", "• residuals look gaussian", "1. first", "│ quoted"]);
    expect(rows[0]?.spans).toEqual([{ text: "Fit result", style: "heading" }]);
  });

  test("a table is a grid", () => {
    const rows = markdownLines("| param | value |\n|---|---|\n| **slope** | 0.37 |", widths);
    expect(text(rows)).toEqual([
      "┌───────┬───────┐",
      "│ param │ value │",
      "├───────┼───────┤",
      "│ slope │ 0.37  │",
      "└───────┴───────┘",
    ]);
  });

  test("a table wider than the column narrows its cells and keeps its right border", () => {
    const wide = `| name | note |\n|---|---|\n| a | ${"very long note ".repeat(6)}|`;
    for (const row of markdownLines(wide, { prose: 30, full: 30 })) {
      expect(spansWidth(row.spans)).toBeLessThanOrEqual(30);
    }
    expect(text(markdownLines(wide, { prose: 30, full: 30 }))[1]?.endsWith("│")).toBe(true);
  });

  test("code is never clipped: a long line continues after the mark", () => {
    const code = "residuals = t - (slope * x + icpt)  # one residual per pick, in seconds";
    const rows = markdownLines(`\`\`\`python\nimport numpy as np\n${code}\n\`\`\``, { prose: 30, full: 30 });
    const lines = text(rows);
    expect(lines[0]).toBe("python");
    expect(lines[1]).toBe("│ import numpy as np");
    expect(lines.slice(3).every((row) => row.startsWith("│ ↪ "))).toBe(true);
    for (const row of rows) expect(spansWidth(row.spans)).toBeLessThanOrEqual(30);
    const back = lines.slice(2).map((row) => row.replace(/^│ (↪ )?/, "")).join("");
    expect(back).toBe(code);
    expect(rows.every((row) => row.lang === "python")).toBe(true);
  });

  test("markdown inside a fence is code, and an open fence is code to the end", () => {
    const rows = markdownLines("```\n# not a heading\n- not a list", widths);
    expect(text(rows)).toEqual(["│ # not a heading", "│ - not a list"]);
    expect(fenceSegments(["a", "~~~sh", "ls", "```", "~~~", "b"])).toEqual([
      { code: false, lines: ["a"] },
      { code: true, lang: "sh", lines: ["ls", "```"] },
      { code: false, lines: ["b"] },
    ]);
  });

  test("blank rows: none first or last, never two in a row", () => {
    expect(text(markdownLines("\n\none\n\n\n\ntwo\n\n", widths))).toEqual(["one", "", "two"]);
    expect(text(markdownLines("```\na\n\n\nb\n```", widths))).toEqual(["│ a", "│", "│", "│ b"]);
  });

  test("softWrap drops nothing, also when a column is too narrow for a wide glyph", () => {
    expect(softWrap("abcdefghij", 4, 3)).toEqual(["abcd", "efg", "hij"]);
    expect(softWrap("", 4, 3)).toEqual([""]);
    expect(softWrap("残差", 1, 1).join("")).toBe("残差");
  });

  test("prose wraps at the prose width while code uses the full width", () => {
    const prose = "word ".repeat(30).trim();
    const rows = markdownLines(`${prose}\n\`\`\`\n${"x".repeat(60)}\n\`\`\``, { prose: 40, full: 70 });
    const lines = text(rows);
    expect(Math.max(...lines.slice(0, -1).map(displayWidth))).toBeLessThanOrEqual(40);
    expect(lines[lines.length - 1]).toBe(`│ ${"x".repeat(60)}`);
  });
});
