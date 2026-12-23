/** Lane UX-S6b, task ux-s6b-05: the citation body. */

import { describe, expect, test } from "bun:test";
import { wrapProseLine } from "../../../r4-console-core/src/lib/markdown-wrap";
import { span, truncateSpans } from "../../../r4-console-core/src/render/index";
import { NO_PASSAGE, citationLines } from "../../src/shell2/viewers/render-citation";
import type { CitationView } from "../../src/shell2/viewers/types";

const CITE: CitationView = {
  title: "Smith 2020",
  sourceId: "src-1",
  artifactId: "art-9",
  text: "para one is here\n\nsecond\n",
  chunks: [3, 4],
};

describe("citationLines", () => {
  test("title, source line, a blank, then the passage with its blank lines", () => {
    expect(citationLines(CITE, 60)).toEqual([
      { spans: [span("Smith 2020", "bold")] },
      { spans: [span("source src-1 · artifact art-9 · chunks 3, 4", "dim")] },
      { spans: [] },
      { spans: [span("para one is here")] },
      { spans: [] },
      { spans: [span("second")] },
    ]);
  });

  test("no artifact and no chunks: the source alone", () => {
    const lines = citationLines({ ...CITE, artifactId: "", chunks: [] }, 40);
    expect(lines[1]).toEqual({ spans: [span("source src-1", "dim")] });
  });

  test("the head lines are cut to the width", () => {
    const lines = citationLines({ ...CITE, title: "A very long title of a paper" }, 10);
    expect(lines[0]).toEqual({ spans: truncateSpans([span("A very long title of a paper", "bold")], 10) });
    expect(lines[1]).toEqual({ spans: truncateSpans([span("source src-1 · artifact art-9 · chunks 3, 4", "dim")], 10) });
  });

  test("prose wraps at the width, a wide viewer included (QA 2026-12-14: no 100-column cap)", () => {
    const words = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
    const wide = citationLines({ ...CITE, text: words }, 200).slice(3);
    expect(wide).toEqual(wrapProseLine(words, 200).map((piece) => ({ spans: [span(piece)] })));
    const narrow = citationLines({ ...CITE, text: words }, 30).slice(3);
    expect(narrow).toEqual(wrapProseLine(words, 30).map((piece) => ({ spans: [span(piece)] })));
    expect(Math.max(...wide.map((line) => Bun.stringWidth(line.spans[0]?.text ?? "")))).toBeGreaterThan(100);
  });

  test("a passage with no text says so", () => {
    expect(citationLines({ ...CITE, text: " \n " }, 40).slice(3)).toEqual([{ spans: [span(NO_PASSAGE, "dim")] }]);
  });

  test("a line of blanks is an empty line", () => {
    expect(citationLines({ ...CITE, text: "a\n   \nb" }, 40).slice(3)).toEqual([
      { spans: [span("a")] },
      { spans: [] },
      { spans: [span("b")] },
    ]);
  });
});
