/** The generic picker as rows (task ux-s6a-02, src/shell2/pages/picker-render.ts). */

import { describe, expect, it } from "bun:test";
import { rowText, spansWidth } from "../../../r4-console-core/src/render/index";
import {
  PICKER_FILTER_HINT,
  PICKER_MIN_WIDTH,
  PICKER_TITLE_MAX,
  PICKER_TITLE_MIN,
  type PickerRenderInput,
  pickerGroupTitle,
  pickerLines,
  pickerPrompt,
  pickerRowLine,
  pickerTitleWidth,
} from "../../src/shell2/pages/picker-render";
import type { PickerGroup, PickerItem } from "../../src/shell2/pages/types";


const GROUPS: readonly PickerGroup[] = [
  { key: "workflows", title: "Workflows" },
  { key: "skills", title: "Skills" },
];

function item(id: string, over: Partial<PickerItem> = {}): PickerItem {
  return { id, group: "workflows", title: id, detail: "", right: "", ...over };
}

function input(over: Partial<PickerRenderInput> = {}): PickerRenderInput {
  return { rows: [], groups: GROUPS, selectedId: "", filter: "", empty: "nothing here", width: 60, height: 8, ...over };
}

const texts = (rows: readonly { spans: readonly { text: string }[] }[]): string[] => rows.map((row) => rowText(row as never));

describe("pickerTitleWidth", () => {
  it("no rows: the minimum", () => {
    expect(pickerTitleWidth([], 120)).toBe(PICKER_TITLE_MIN);
  });

  it("the widest title, between the limits", () => {
    expect(pickerTitleWidth([item("a", { title: "abcdefghijkl" }), item("b")], 120)).toBe(12);
    expect(pickerTitleWidth([item("a", { title: "ab" })], 120)).toBe(PICKER_TITLE_MIN);
    expect(pickerTitleWidth([item("a", { title: "x".repeat(80) })], 300)).toBe(PICKER_TITLE_MAX);
  });

  it("at most a third of the width; the minimum wins on a narrow screen", () => {
    expect(pickerTitleWidth([item("a", { title: "x".repeat(40) })], 60)).toBe(20);
    expect(pickerTitleWidth([item("a", { title: "x".repeat(40) })], 20)).toBe(PICKER_TITLE_MIN);
  });

  it("counts terminal columns (a CJK character is two)", () => {
    expect(pickerTitleWidth([item("a", { title: "日本語日本語" })], 120)).toBe(12);
  });
});

describe("pickerGroupTitle", () => {
  it("is one bold span in upper case with the count", () => {
    expect(pickerGroupTitle("Workflows", 2)).toEqual({ region: "thread", spans: [{ text: " WORKFLOWS (2)", style: "bold" }] });
  });
});

describe("pickerPrompt", () => {
  it("names the filter hint when there is no filter", () => {
    expect(pickerPrompt("", 40)).toEqual({ region: "thread", spans: [{ text: " › ", style: "bold" }, { text: PICKER_FILTER_HINT, style: "dim" }] });
  });

  it("shows the filter", () => {
    expect(pickerPrompt("fit", 40)).toEqual({ region: "thread", spans: [{ text: " › ", style: "bold" }, { text: "fit" }] });
  });

  it("is cut to the width", () => {
    expect(spansWidth(pickerPrompt("x".repeat(100), 20).spans)).toBeLessThanOrEqual(20);
  });

  it("cleans control characters of the filter", () => {
    expect(rowText(pickerPrompt("a\x1b[2Jb", 40))).not.toContain("\x1b");
  });
});

describe("pickerRowLine", () => {
  it("a plain row: blanks, title padded, dim detail, dim right side at the end", () => {
    const row = pickerRowLine(item("fit", { detail: "fit it", right: "shared" }), { selected: false, width: 40, titleWidth: 8 });
    expect(row.region).toBe("thread");
    expect(row.id).toBe("fit");
    expect(row.spans).toEqual([
      { text: " " },
      { text: " " },
      { text: " " },
      { text: "fit" },
      { text: "       " },
      { text: "fit it", style: "dim" },
      { text: "               " },
      { text: "shared", style: "dim" },
    ]);
    expect(spansWidth(row.spans)).toBe(40);
  });

  it("the selected row has the focus bar and a bold title", () => {
    const row = pickerRowLine(item("fit"), { selected: true, width: 40, titleWidth: 8 });
    expect(row.spans.slice(0, 4)).toEqual([{ text: " " }, { text: "▌", style: "bold" }, { text: " " }, { text: "fit", style: "bold" }]);
  });

  it("a state draws its glyph, styled by the state, then one blank", () => {
    const row = pickerRowLine(item("fit", { state: "failed" }), { selected: false, width: 40, titleWidth: 8 });
    expect(row.spans.slice(3, 6)).toEqual([{ text: "✗", style: "failed" }, { text: " " }, { text: "fit" }]);
  });

  it("no detail and no right side: the row ends after the title pad", () => {
    const row = pickerRowLine(item("fit"), { selected: false, width: 40, titleWidth: 8 });
    expect(rowText(row)).toBe("   fit");
  });

  it("a long title is cut to the title column", () => {
    const row = pickerRowLine(item("a", { title: "abcdefghijklmnop", detail: "d" }), { selected: false, width: 40, titleWidth: 8 });
    expect(rowText(row)).toBe("   abcdefg…  d");
  });

  it("the right side is never cut before the left", () => {
    const row = pickerRowLine(item("a", { title: "abc", detail: "x".repeat(60), right: "running" }), { selected: false, width: 30, titleWidth: 8 });
    expect(spansWidth(row.spans)).toBe(30);
    expect(rowText(row).endsWith("running")).toBe(true);
  });

  it("cleans control characters of every text", () => {
    const row = pickerRowLine(item("a", { title: "t\x1b]52;c;x\x07", detail: "d\x1b[31m", right: "r\x9b" }), { selected: false, width: 60, titleWidth: 12 });
    const text = rowText(row);
    expect(text).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/u);
  });
});

describe("pickerLines", () => {
  it("height 0 gives nothing, height 1 only the prompt", () => {
    expect(pickerLines(input({ height: 0 }))).toEqual([]);
    expect(texts(pickerLines(input({ height: 1 })))).toEqual(["  › type to filter".slice(1)]);
  });

  it("an empty page: the empty words, blanks, the prompt", () => {
    const rows = pickerLines(input({ height: 4 }));
    expect(rows).toHaveLength(4);
    expect(rows[0]?.spans).toEqual([{ text: " " }, { text: "· ", style: "dim" }, { text: "nothing here", style: "dim" }]);
    expect(rows[1]).toEqual({ region: "thread", spans: [] });
    expect(texts(rows)[3]).toBe(` › ${PICKER_FILTER_HINT}`);
  });

  it("an empty filter result names the filter", () => {
    const rows = pickerLines(input({ height: 3, filter: "zz" }));
    expect(texts(rows)[0]).toBe(' · nothing matches "zz"');
    expect(texts(rows)[2]).toBe(" › zz");
  });

  it("groups in the order of `groups`, each with its count; unknown groups after, titled by key", () => {
    const rows = [item("s1", { group: "skills" }), item("w1"), item("x1", { group: "extra" }), item("w2")];
    const out = texts(pickerLines(input({ rows, height: 9 })));
    // The selected row is the first row GIVEN (s1), wherever it is drawn.
    expect(out).toEqual([" WORKFLOWS (2)", "   w1", "   w2", " SKILLS (1)", " ▌ s1", " EXTRA (1)", "   x1", "", " › type to filter"]);
  });

  it("selects the row of selectedId, else the first", () => {
    const rows = [item("w1"), item("w2")];
    expect(texts(pickerLines(input({ rows, selectedId: "w2", height: 4 })))).toEqual([" WORKFLOWS (2)", "   w1", " ▌ w2", " › type to filter"]);
    expect(texts(pickerLines(input({ rows, selectedId: "gone", height: 4 })))[1]).toBe(" ▌ w1");
  });

  it("every row is at most the width; the width is at least PICKER_MIN_WIDTH", () => {
    const rows = [item("w1", { detail: "x".repeat(200), right: "shared" })];
    for (const row of pickerLines(input({ rows, width: 5, height: 4 }))) expect(spansWidth(row.spans)).toBeLessThanOrEqual(PICKER_MIN_WIDTH);
    const wide = pickerLines(input({ rows, width: 50, height: 4 }));
    expect(spansWidth(wide[1]?.spans ?? [])).toBe(50);
  });

  it("a long body is a window around the selected row", () => {
    const rows = Array.from({ length: 30 }, (_, index) => item(`w${index}`));
    const out = texts(pickerLines(input({ rows, selectedId: "w20", height: 6 })));
    // body: title + 30 rows; selectedLine 21; room 5; start min(31-5, 21-2) = 19
    expect(out).toEqual(["   w18", "   w19", " ▌ w20", "   w21", "   w22", " › type to filter"]);
    const top = texts(pickerLines(input({ rows, selectedId: "w0", height: 4 })));
    expect(top).toEqual([" WORKFLOWS (30)", " ▌ w0", "   w1", " › type to filter"]);
    const end = texts(pickerLines(input({ rows, selectedId: "w29", height: 4 })));
    expect(end).toEqual(["   w27", "   w28", " ▌ w29", " › type to filter"]);
  });

  it("every row has region thread", () => {
    for (const row of pickerLines(input({ rows: [item("w1")], height: 5 }))) expect(row.region).toBe("thread");
  });
});

describe("adversarial review (UX-S6a-rv)", () => {
  it("a filter wider than the prompt shows its end, where the typing is", () => {
    const row = pickerPrompt(`${"a".repeat(100)}tail9`, 40);
    expect(rowText(row).endsWith("tail9")).toBe(true);
    expect(rowText(row).startsWith(" › …")).toBe(true);
    expect(spansWidth(row.spans)).toBe(40);
    expect(spansWidth(pickerPrompt("界".repeat(60), 41).spans)).toBeLessThanOrEqual(41);
  });
});
