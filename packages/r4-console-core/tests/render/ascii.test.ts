/** The ASCII set of a whole screen (2026-12-25): every mark and line the
 * console draws, in one column each; what somebody wrote stays. */

import { describe, expect, test } from "bun:test";

import { displayWidth } from "../../src/lib/markdown-wrap";
import { ASCII_MARKS, MARK, STATE_GLYPHS, STATE_GLYPHS_ASCII, asciiRow, asciiText, markdownLines, quoted, renderLines, rowText, span } from "../../src/render";
import { ASCII_GLYPHS, GLYPHS, type TaskRowParts, emptyTasksLine, taskRowText } from "../../src/tasks";
import { GOLDEN, WIDTHS } from "./fixtures";

const ascii = (text: string) => /^[\x20-\x7e]*$/u.test(text);

describe("the ASCII marks", () => {
  test("each is one printable column, and so is what it replaces", () => {
    for (const [mark, plain] of Object.entries(ASCII_MARKS)) {
      expect([mark, displayWidth(mark)]).toEqual([mark, 1]);
      expect([mark, plain.length, ascii(plain)]).toEqual([mark, 1, true]);
    }
  });

  test("they hold every mark, and agree with the state set and the Task set", () => {
    for (const mark of Object.values(MARK)) expect(ASCII_MARKS[mark]).toBeDefined();
    for (const [key, glyph] of Object.entries(STATE_GLYPHS)) {
      if (!ascii(glyph) && key !== "running") expect(asciiText(glyph)).toBe(STATE_GLYPHS_ASCII[key as keyof typeof STATE_GLYPHS]);
    }
    for (const [kind, glyph] of Object.entries(GLYPHS.kind)) expect([kind, asciiText(glyph)]).toEqual([kind, ASCII_GLYPHS.kind[kind] as string]);
  });
});

describe("the Tasks list in the ASCII set", () => {
  test("an empty list and the joints of an activity", () => {
    expect(emptyTasksLine(undefined, 40)).toBe(" · no tasks");
    expect(emptyTasksLine(undefined, 40, true)).toBe(" - no tasks");
    const parts = { glyph: ">", title: "a → b", shortTitle: "a → b", state: "*", what: "round 2 · read…", needsYou: false, elapsed: "", origin: "", badge: "", indent: 0 };
    expect(taskRowText(parts as unknown as TaskRowParts, 50, { ascii: true })).toBe("   > a → b * round 2 - read~");
  });
});

describe("a drawn row in the ASCII set", () => {
  const spans = (...row: Parameters<typeof asciiRow>[0]["spans"]) => asciiRow({ spans: row }).spans.map((one) => one.text);

  test("the console's wording is replaced; a command, a link, a quote and prose are not", () => {
    expect(spans(span("▤ "), span("a → b.csv"), span(" · figure", "dim"))).toEqual(["= ", "a → b.csv", " - figure"]);
    expect(spans(span("echo 'a · b' …", "code"), span("https://x/·", "link"), quoted("so a → b", "dim"))).toEqual(["echo 'a · b' …", "https://x/·", "so a → b"]);
    expect(spans(span("−3", "diffDel"), span("−3 is a line", "diffDel"))).toEqual(["-3", "−3 is a line"]);
  });

  test("the end of a turn is not a corner", () => {
    expect(spans(span("└ ", "dim"), span("✓", "done"), span(" 41s · 7 tools", "dim")).join("")).toBe("L + 41s - 7 tools");
    expect(asciiText(" └──┴─┘")).toBe(" +--+-+");
  });

  test("the header and the footer are the console's; twice is once", () => {
    const row = asciiRow({ region: "footer" as const, spans: [span("chat · 1-3 or ↑↓ enter")] });
    expect(row.spans[0]?.text).toBe("chat - 1-3 or ^v enter");
    expect(asciiRow(row)).toEqual(row);
  });

  test("a table has ASCII lines and its cells whole; a quote and a list keep their words", () => {
    const rows = markdownLines("| a | b → c |\n|---|---|\n| 1 | 2 · 3 |\n\n> so a → b\n\n- one → two", { prose: 60, full: 60 }).map((line) => rowText(asciiRow(line)));
    expect(rows).toEqual(["+---+-------+", "| a | b → c |", "+---+-------+", "| 1 | 2 · 3 |", "+---+-------+", "", "| so a → b", "", "* one → two"]);
  });
});

/** What the fixtures' people and tools wrote themselves: an em dash in a
 * result line, a section sign in a citation. */
const WRITTEN = ['9 tools — "3 prior fits', "picks.md §2"];

describe("every golden screen in the ASCII set", () => {
  test.each(Object.keys(GOLDEN))("%s: same widths, and only written text is not ASCII", (state) => {
    for (const width of WIDTHS) {
      const { view, ui } = (GOLDEN[state] as (typeof GOLDEN)[string])();
      const { ascii: _own, ...rest } = ui;
      const before = renderLines(view, width, { ...rest, reducedMotion: true });
      const after = renderLines(view, width, { ...rest, ascii: true });
      expect(after.map((row) => displayWidth(rowText(row)))).toEqual(before.map((row) => displayWidth(rowText(row))));
      const left = after.flatMap((row) => row.spans.map((one) => one.text).filter((text) => !ascii(text)));
      expect(left.filter((text) => !WRITTEN.some((word) => text.includes(word)))).toEqual([]);
    }
  });
});
