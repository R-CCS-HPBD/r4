/** Lane UX-S6b, task ux-s6b-02: the diff body. */

import { describe, expect, test } from "bun:test";
import { NO_CHANGES, diffLines } from "../../src/shell2/viewers/render-diff";

const DIFF = ["diff --git a/f b/f", "--- a/f", "+++ b/f", "@@ -1,3 +1,3 @@", " keep", "-old", "+new", " end", ""].join("\n");

describe("diffLines", () => {
  test("an empty diff says so", () => {
    expect(diffLines("", 40)).toEqual([{ spans: [{ text: NO_CHANGES, style: "dim" }] }]);
    expect(diffLines("  \n", 40)).toEqual([{ spans: [{ text: NO_CHANGES, style: "dim" }] }]);
  });

  test("meta dim, hunk heading, numbered rows with sign and style; no line for the trailing newline", () => {
    expect(diffLines(DIFF, 80)).toEqual([
      { spans: [{ text: "diff --git a/f b/f", style: "dim" }] },
      { spans: [{ text: "--- a/f", style: "dim" }] },
      { spans: [{ text: "+++ b/f", style: "dim" }] },
      { spans: [{ text: "@@ -1,3 +1,3 @@", style: "heading" }] },
      { spans: [{ text: "1 1 ", style: "dim" }, { text: "  keep" }] },
      { spans: [{ text: "2   ", style: "dim" }, { text: "- old", style: "failed" }] },
      { spans: [{ text: "  2 ", style: "dim" }, { text: "+ new", style: "done" }] },
      { spans: [{ text: "3 3 ", style: "dim" }, { text: "  end" }] },
    ]);
  });

  test("the gutter is as wide as the largest line number", () => {
    const lines = diffLines("@@ -99,2 +100,2 @@\n a\n b", 80);
    expect(lines[1]).toEqual({ spans: [{ text: " 99 100 ", style: "dim" }, { text: "  a" }] });
    expect(lines[2]).toEqual({ spans: [{ text: "100 101 ", style: "dim" }, { text: "  b" }] });
  });

  test("a long row wraps under the mark and keeps its style; nothing is clipped", () => {
    const lines = diffLines("@@ -1 +1 @@\n+abcdefgh", 12);
    expect(lines.slice(1)).toEqual([
      { spans: [{ text: "  1 ", style: "dim" }, { text: "+ abcdef", style: "done" }] },
      { spans: [{ text: "  ↪ ", style: "dim" }, { text: "gh", style: "done" }] },
    ]);
  });

  test("a long hunk header wraps at the full width with the same style", () => {
    const lines = diffLines("@@ -1,2 +1,2 @@ function name", 10);
    expect(lines.map((line) => line.spans[0]?.text)).toEqual(["@@ -1,2 +1", ",2 @@ func", "tion name"]);
    expect(lines.map((line) => line.spans.map((s) => s.text).join("")).join("")).toBe("@@ -1,2 +1,2 @@ function name");
    for (const line of lines) expect(line.spans[0]?.style).toBe("heading");
    expect(lines[0]?.spans[0]?.text).toBe("@@ -1,2 +1");
  });

  test("a row before any hunk counts from 0: a one-digit gutter", () => {
    const lines = diffLines("+x", 20);
    expect(lines).toEqual([{ spans: [{ text: "  0 ", style: "dim" }, { text: "+ x", style: "done" }] }]);
  });
});
