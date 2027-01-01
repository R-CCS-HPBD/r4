/**
 * The terminal's reading of the core's rows (`src/shell2/thread/styles.ts`),
 * as changed on 2026-12-24 for the next-shell parity wave (lane chat):
 * diff styles (G01, G04, G05, G38), terminal hyperlinks (G02) and code
 * coloured by language at paint time (G03, G04).
 */

import { afterEach, describe, expect, test } from "bun:test";
import type { Row, Span } from "../../../r4-console-core/src/render/index";
import { DEFAULT_A11Y, setActiveA11y } from "../../src/shell2/settings";
import { STYLE_LOOKS, rowStyledText } from "../../src/shell2/thread/styles";

afterEach(() => setActiveA11y());

function chunks(spans: Span[], lang?: string) {
  const row: Pick<Row, "spans" | "lang"> = lang === undefined ? { spans } : { spans, lang };
  return rowStyledText(row).chunks;
}

const colourOf = (chunk: { fg?: unknown }): string => JSON.stringify(chunk.fg);

describe("diff styles", () => {
  test("added, removed and hunk lines each have a colour of their own", () => {
    for (const style of ["diffAdd", "diffDel", "diffHunk"] as const) expect(STYLE_LOOKS[style]).toBeDefined();
    const [add, del, hunk, plain] = chunks([
      { text: "+a", style: "diffAdd" },
      { text: "-b", style: "diffDel" },
      { text: "@@", style: "diffHunk" },
      { text: " c" },
    ]);
    const colours = [add, del, hunk, plain].map((chunk) => colourOf(chunk as { fg?: unknown }));
    expect(new Set(colours).size).toBe(4);
  });
});

describe("G02: a span with a target is a terminal hyperlink", () => {
  const href = "https://example.org/ak135";

  test("the label and the address both carry the link", () => {
    const [label, address, plain] = chunks([{ text: "the model", style: "link", href }, { text: href, style: "dim", href }, { text: " end" }]);
    expect(label?.link).toEqual({ url: href });
    expect(address?.link).toEqual({ url: href });
    expect(plain?.link).toBeUndefined();
  });

  test("only an http or https address without blanks or controls is handed to the terminal", () => {
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "https://example.org/a b", "https://example.org/\u001b]8;;x", ""]) {
      const [chunk] = chunks([{ text: "x", style: "link", href: bad }]);
      expect(chunk?.link).toBeUndefined();
      expect(chunk?.text).toBe("x");
    }
  });

  test("no colour keeps the link", () => {
    setActiveA11y({ ...DEFAULT_A11Y, color: false });
    const [chunk] = chunks([{ text: "the model", style: "link", href }]);
    expect(chunk?.link).toEqual({ url: href });
    expect(chunk?.fg).toBeUndefined();
  });
});

describe("G03, G04: the code of a row that names its language", () => {
  const bar: Span = { text: "│ ", style: "border" };

  test("Python: keyword, string and comment are told apart from the rest; the text is unchanged", () => {
    const source = 'def fit(x): return "ok", 42  # done';
    const out = chunks([bar, { text: source, style: "code" }], "python");
    expect(out.map((chunk) => chunk.text).join("")).toBe(`│ ${source}`);
    const colour = (text: string): string => colourOf(out.find((chunk) => chunk.text.includes(text)) as { fg?: unknown });
    // A number has the palette's `knowledge` colour, which the default
    // theme shares with plain code: it is its own chunk all the same.
    expect(new Set([colour("def"), colour('"ok"'), colour("# done"), colour("fit")]).size).toBe(4);
    expect(out.some((chunk) => chunk.text === "42")).toBe(true);
  });

  test("a shell command and a fence language the tokenizer knows by another name", () => {
    const sh = chunks([{ text: 'for f in *.py; do echo "$f"; done', style: "code" }], "sh");
    expect(sh.length).toBeGreaterThan(3);
    const ts = chunks([{ text: "const x = 1;", style: "code" }], "typescript");
    expect(ts.length).toBeGreaterThan(1);
  });

  test("a row without a language, an unknown language, and a span that is not code stay whole", () => {
    const source = 'def fit(x): return "ok"';
    expect(chunks([{ text: source, style: "code" }])).toHaveLength(1);
    expect(chunks([{ text: source, style: "code" }], "")).toHaveLength(1);
    expect(chunks([{ text: source, style: "code" }], "fortran")).toHaveLength(1);
    expect(chunks([{ text: "python", style: "dim" }], "python")).toHaveLength(1);
  });

  test("no colour: the code is one chunk with no colour", () => {
    setActiveA11y({ ...DEFAULT_A11Y, color: false });
    const out = chunks([{ text: 'def fit(x): return "ok"', style: "code" }], "python");
    expect(out).toHaveLength(1);
    expect(out[0]?.fg).toBeUndefined();
  });
});
