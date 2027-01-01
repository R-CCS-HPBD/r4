import { describe, expect, test } from "bun:test";
import { reuseRenderItems, type RenderItem } from "../src/ui/MarkdownBlock";

const line = (text: string): RenderItem => ({ type: "line", fg: undefined, text, kind: "plain" });
const code = (...lines: string[]): RenderItem => ({ type: "code", lang: "ts", lines });
const table = (...rows: string[][]): RenderItem => ({
  type: "table",
  table: { header: ["name", "value"], rows },
});

describe("incremental Markdown identity", () => {
  test("completed prefixes keep their identity; only the changed item is replaced", () => {
    const before = [line("heading"), code("const x = 1;", "const y = 2;"), table(["a", "1"]), line("tail")];
    const after = [line("heading"), code("const x = 1;", "const y = 2;"), table(["a", "1"]), line("tail grows")];
    const actual = reuseRenderItems(before, after);
    expect(actual.slice(0, 3)).toEqual(before.slice(0, 3));
    expect(actual[0]).toBe(before[0]);
    expect(actual[1]).toBe(before[1]);
    expect(actual[2]).toBe(before[2]);
    expect(actual[3]).not.toBe(before[3]);
    expect(actual[3]).toEqual(after[3]);
  });

  test("all item types replace when their semantic content changes", () => {
    const before = [line("old"), code("old"), table(["old"])];
    const after = [line("new"), code("new"), table(["new"])];
    const actual = reuseRenderItems(before, after);
    expect(actual).toEqual(after);
    actual.forEach((item, index) => expect(item).not.toBe(before[index]));
  });
});
