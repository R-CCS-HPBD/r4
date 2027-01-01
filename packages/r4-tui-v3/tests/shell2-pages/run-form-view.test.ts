/** The "run workflow" form on screen (task ux-s6a-06, src/shell2/pages/run-form-view.ts). */

import { describe, expect, it } from "bun:test";
import { rowText, spansWidth } from "../../../r4-console-core/src/render/index";
import { FORM_MIN_WIDTH, LABEL_MAX, LABEL_MIN, applyFormKey, formFieldLine, formLabelWidth, formLines } from "../../src/shell2/pages/run-form-view";
import { FORM_TEXT_MAX, type FormKeyResult, type RunField, type RunForm } from "../../src/shell2/pages/types";


function field(name: string, over: Partial<RunField> = {}): RunField {
  return { name, type: "string", required: false, description: "", value: "", ...over };
}

function form(over: Partial<RunForm> = {}): RunForm {
  return {
    workflow: "fit",
    version: "",
    description: "",
    fields: [field("input", { required: true }), field("degree", { type: "integer", value: "1" }), field("plot", { type: "boolean" })],
    selected: 0,
    error: "",
    ...over,
  };
}

function press(start: RunForm, chords: readonly string[]): FormKeyResult {
  let result: FormKeyResult = { form: start };
  for (const chord of chords) result = applyFormKey(result.form, chord);
  return result;
}

const texts = (rows: readonly { spans: readonly { text: string }[] }[]): string[] => rows.map((row) => rowText(row as never));

describe("applyFormKey: moving", () => {
  it("a chord named like an object key changes nothing (integrator review)", () => {
    const start = form({ selected: 1 });
    for (const chord of ["constructor", "valueOf"]) expect(applyFormKey(start, chord).form).toBe(start);
  });

  it("down and tab go to the next field, up and shift+tab back; they stop at the ends", () => {
    expect(press(form(), ["down"]).form.selected).toBe(1);
    expect(press(form(), ["tab", "tab", "tab", "tab"]).form.selected).toBe(2);
    expect(press(form({ selected: 2 }), ["up"]).form.selected).toBe(1);
    expect(press(form({ selected: 2 }), ["shift+tab", "shift+tab", "shift+tab"]).form.selected).toBe(0);
  });

  it("a move that stays returns the same object", () => {
    const first = form();
    expect(applyFormKey(first, "up").form).toBe(first);
    const last = form({ selected: 2 });
    expect(applyFormKey(last, "down").form).toBe(last);
  });
});

describe("applyFormKey: editing", () => {
  it("typed text goes to the selected field and clears the error", () => {
    const start = form({ selected: 1, error: "degree must be a whole number", touched: ["degree"] });
    const result = press(start, ["2", "space", "x"]);
    expect(result.form.fields[1]?.value).toBe("12 x");
    expect(result.form.error).toBe("");
    expect(result.effect).toBeUndefined();
  });

  it("never mutates the old form", () => {
    const start = form();
    const before = JSON.stringify(start);
    const result = applyFormKey(start, "a");
    expect(JSON.stringify(start)).toBe(before);
    expect(result.form).not.toBe(start);
    expect(result.form.fields).not.toBe(start.fields);
    expect(result.form.fields[0]?.value).toBe("a");
  });

  it("backspace removes one code point; on an empty value it does nothing", () => {
    expect(press(form({ fields: [field("a", { value: "x😀" })] }), ["backspace"]).form.fields[0]?.value).toBe("x");
    const empty = form();
    expect(applyFormKey(empty, "backspace").form).toBe(empty);
  });

  it("ctrl+u empties the value", () => {
    expect(press(form({ selected: 1 }), ["ctrl+u"]).form.fields[1]?.value).toBe("");
    const empty = form();
    expect(applyFormKey(empty, "ctrl+u").form).toBe(empty);
  });

  it("a value stops at FORM_TEXT_MAX code points", () => {
    const full = form({ fields: [field("a", { value: "x".repeat(FORM_TEXT_MAX) })], touched: ["a"] });
    expect(applyFormKey(full, "y").form).toBe(full);
  });

  it("control characters and other chords change nothing", () => {
    const start = form();
    for (const chord of ["\x1b", "\x7f", "ctrl+x", "f5", "left", "pagedown"]) {
      const result = applyFormKey(start, chord);
      expect(result.form).toBe(start);
      expect(result.effect).toBeUndefined();
    }
  });
});

describe("applyFormKey: effects", () => {
  it("enter asks for the review and escape closes; the form is unchanged", () => {
    const start = form();
    expect(applyFormKey(start, "enter")).toEqual({ form: start, effect: { kind: "review" } });
    expect(applyFormKey(start, "enter").form).toBe(start);
    expect(applyFormKey(start, "escape")).toEqual({ form: start, effect: { kind: "close" } });
  });

  it("with no fields only enter and escape act", () => {
    const empty = form({ fields: [] });
    expect(applyFormKey(empty, "a").form).toBe(empty);
    expect(applyFormKey(empty, "down").form).toBe(empty);
    expect(applyFormKey(empty, "enter").effect).toEqual({ kind: "review" });
  });
});

describe("formLabelWidth", () => {
  it("the widest label (with * when required), between the limits", () => {
    expect(formLabelWidth([], 80)).toBe(LABEL_MIN);
    expect(formLabelWidth([field("ab")], 80)).toBe(LABEL_MIN);
    expect(formLabelWidth([field("stations", { required: true })], 80)).toBe(9);
    expect(formLabelWidth([field("x".repeat(50))], 200)).toBe(LABEL_MAX);
    expect(formLabelWidth([field("x".repeat(50))], 30)).toBe(10);
    expect(formLabelWidth([field("x".repeat(50))], 12)).toBe(LABEL_MIN);
  });
});

describe("formFieldLine", () => {
  it("label padded, then the value", () => {
    const row = formFieldLine(field("degree", { value: "2" }), { selected: false, width: 40, labelWidth: 8 });
    expect(row.region).toBe("thread");
    expect(row.spans).toEqual([{ text: " " }, { text: " " }, { text: " " }, { text: "degree" }, { text: "    " }, { text: "2" }]);
  });

  it("selected: focus bar and bold label; required: a star; empty: the type, dim", () => {
    const row = formFieldLine(field("input", { required: true }), { selected: true, width: 40, labelWidth: 8 });
    expect(row.spans).toEqual([
      { text: " " },
      { text: "▌", style: "bold" },
      { text: " " },
      { text: "input*", style: "bold" },
      { text: "    " },
      { text: "<string>", style: "dim" },
    ]);
  });

  it("is cut to the width and cleans control characters", () => {
    const row = formFieldLine(field("a", { value: `x\x1b[2J${"y".repeat(80)}` }), { selected: false, width: 30, labelWidth: 6 });
    expect(spansWidth(row.spans)).toBeLessThanOrEqual(30);
    expect(rowText(row)).not.toContain("\x1b");
  });
});

describe("formLines", () => {
  it("head, description, blank, fields, the selected field's description, the error, then blanks", () => {
    const start = form({
      version: "1.2.0",
      description: "fit a line",
      fields: [field("input", { required: true, description: "the picks file" }), field("degree", { type: "integer", value: "1" })],
      error: "input is required",
    });
    const rows = formLines(start, 40, 10);
    expect(rows).toHaveLength(10);
    expect(texts(rows)).toEqual([
      " ▶ fit @1.2.0",
      " fit a line",
      "",
      " ▌ input*  <string>",
      "   degree  1",
      "",
      " the picks file",
      " ✗ input is required",
      "",
      "",
    ]);
    expect(rows[0]?.spans).toEqual([{ text: " ▶ ", style: "bold" }, { text: "fit", style: "bold" }, { text: " @1.2.0", style: "dim" }]);
    expect(rows[1]?.spans).toEqual([{ text: " " }, { text: "fit a line", style: "dim" }]);
    expect(rows[6]?.spans).toEqual([{ text: " " }, { text: "the picks file", style: "dim" }]);
    expect(rows[7]?.spans).toEqual([{ text: " ✗ input is required", style: "failed" }]);
  });

  it("no description and no fields", () => {
    expect(texts(formLines(form({ fields: [] }), 40, 4))).toEqual([" ▶ fit", "", " this workflow takes no parameters", ""]);
  });

  it("height 0 is nothing; every row fits the width; the width is at least FORM_MIN_WIDTH", () => {
    expect(formLines(form(), 40, 0)).toEqual([]);
    for (const row of formLines(form({ description: "d".repeat(100) }), 5, 8)) expect(spansWidth(row.spans)).toBeLessThanOrEqual(FORM_MIN_WIDTH);
    for (const row of formLines(form(), 40, 8)) expect(row.region).toBe("thread");
  });

  it("a long form is a window around the selected field", () => {
    const fields = Array.from({ length: 20 }, (_, index) => field(`f${index}`));
    const rows = texts(formLines(form({ fields, selected: 15 }), 40, 5));
    // body: head, blank, 20 fields (index 2..21); selectedLine 17; start min(22-5, 17-2) = 15
    expect(rows).toEqual(["   f13     <string>", "   f14     <string>", " ▌ f15     <string>", "   f16     <string>", "   f17     <string>"]);
  });

  it("cleans control characters of the head", () => {
    expect(texts(formLines(form({ workflow: "w\x1b]0;x\x07", description: "\x9bd" }), 40, 3)).join("")).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/u);
  });
});

describe("adversarial review (UX-S6a-rv)", () => {
  const many = Array.from({ length: 30 }, (_, index) => field(`f${index}`, { required: index === 0 }));

  it("a refusal stays on screen under a form taller than the page", () => {
    const rows = texts(formLines(form({ fields: many, selected: 0, error: "f0 is required" }), 60, 10));
    expect(rows).toHaveLength(10);
    expect(rows.at(-1)).toBe(" ✗ f0 is required");
    expect(rows.some((row) => row.includes("▌ f0*"))).toBe(true);
  });

  it("a value wider than its row shows its end, where the typing is", () => {
    const value = `${"x".repeat(60)}END42`;
    const row = rowText(formFieldLine(field("input", { value }), { selected: true, width: 40, labelWidth: 8 }));
    expect(row.endsWith("END42")).toBe(true);
    expect(row).toContain("…");
    const wide = formFieldLine(field("input", { value: "界".repeat(40) }), { selected: true, width: 41, labelWidth: 8 });
    expect(spansWidth(wide.spans)).toBeLessThanOrEqual(41);
  });
});
