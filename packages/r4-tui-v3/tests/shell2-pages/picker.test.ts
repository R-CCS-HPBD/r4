/** The generic picker's keys (task ux-s6a-01, src/shell2/pages/picker.ts). */

import { describe, expect, it } from "bun:test";
import { applyPickerKey, initialPicker, keepPlace, pickerMatches, pickerRows, selectedItem } from "../../src/shell2/pages/picker";
import { type PickerItem, type PickerKeyResult, type PickerState, PICKER_PAGE, PICKER_TEXT_MAX } from "../../src/shell2/pages/types";


function item(id: string, over: Partial<PickerItem> = {}): PickerItem {
  return { id, group: "workflows", title: id, detail: "", right: "", ...over };
}

const ITEMS: readonly PickerItem[] = [
  item("fit", { detail: "fit the residuals" }),
  item("video", { detail: "detect and track", group: "skills" }),
  item("plot", { title: "Plot Maker", detail: "draws figures" }),
];

function state(over: Partial<PickerState> = {}): PickerState {
  return { filter: "", selectedId: "", ...over };
}

function press(start: PickerState, chords: readonly string[], items: readonly PickerItem[] = ITEMS): PickerKeyResult {
  let result: PickerKeyResult = { state: start };
  for (const chord of chords) result = applyPickerKey(result.state, chord, items);
  return result;
}

function many(count: number): PickerItem[] {
  return Array.from({ length: count }, (_, index) => item(`r${index}`));
}

describe("initialPicker", () => {
  it("is empty", () => {
    expect(initialPicker()).toEqual({ filter: "", selectedId: "" });
  });
});

describe("the row the cursor is on (2026-12-25)", () => {
  const rows = [item("m1", { title: "Model" }), item("m2", { title: "Mode", detail: "model" }), item("m3", { title: "Moderation" })];

  it("a filter that is a whole title picks that row, not the first match", () => {
    expect(selectedItem({ filter: "mode", selectedId: "" }, rows)?.id).toBe("m2");
    expect(press({ filter: "Mode ", selectedId: "" }, ["enter"], rows).effect).toEqual({ kind: "choose", id: "m2" });
    expect(selectedItem({ filter: "mod", selectedId: "" }, rows)?.id).toBe("m1");
    expect(selectedItem({ filter: "mode", selectedId: "m3" }, rows)?.id).toBe("m3");
  });

  it("a row that is gone gives its place to the next one; the last one to the row above", () => {
    const at = (selectedId: string): PickerState => ({ filter: "", selectedId });
    expect(keepPlace(at("m2"), rows, [rows[0]!, rows[2]!]).selectedId).toBe("m3");
    expect(keepPlace(at("m3"), rows, rows.slice(0, 2)).selectedId).toBe("m2");
    const same = at("m1");
    expect(keepPlace(same, rows, rows.slice(0, 2))).toBe(same);
    expect(keepPlace(same, rows, [])).toBe(same);
  });
});

describe("matching", () => {
  it("an empty or blank filter matches everything", () => {
    expect(pickerMatches(ITEMS[0] as PickerItem, "")).toBe(true);
    expect(pickerMatches(ITEMS[0] as PickerItem, "   ")).toBe(true);
  });

  it("every word must occur, case-insensitive, in title, detail or group", () => {
    const plot = ITEMS[2] as PickerItem;
    expect(pickerMatches(plot, "plot")).toBe(true);
    expect(pickerMatches(plot, "MAKER figures")).toBe(true);
    expect(pickerMatches(plot, "plot video")).toBe(false);
    expect(pickerMatches(ITEMS[1] as PickerItem, "skills")).toBe(true);
    expect(pickerMatches(plot, "draws  maker")).toBe(true);
  });

  it("does not match the right text or the id alone", () => {
    expect(pickerMatches(item("zzid", { title: "a", right: "shared" }), "shared")).toBe(false);
    expect(pickerMatches(item("zzid", { title: "a" }), "zzid")).toBe(false);
  });

  it("pickerRows keeps the order given", () => {
    expect(pickerRows(ITEMS, "")).toEqual([...ITEMS]);
    expect(pickerRows(ITEMS, "t").map((one) => one.id)).toEqual(["fit", "video", "plot"]);
    expect(pickerRows(ITEMS, "track").map((one) => one.id)).toEqual(["video"]);
    expect(pickerRows(ITEMS, "nothing")).toEqual([]);
  });
});

describe("selection", () => {
  it("the row with selectedId, else the first, else undefined", () => {
    expect(selectedItem(state({ selectedId: "video" }), ITEMS)?.id).toBe("video");
    expect(selectedItem(state({ selectedId: "gone" }), ITEMS)?.id).toBe("fit");
    expect(selectedItem(state(), ITEMS)?.id).toBe("fit");
    expect(selectedItem(state(), [])).toBeUndefined();
  });
});

describe("typing", () => {
  it("typed text goes to the filter and selects the first row again", () => {
    const result = press(state({ selectedId: "plot" }), ["d", "e"]);
    expect(result.state).toEqual({ filter: "de", selectedId: "" });
    expect(result.effect).toBeUndefined();
  });

  it("space is a blank, but not into an empty filter", () => {
    const start = state();
    expect(applyPickerKey(start, "space", ITEMS).state).toBe(start);
    expect(press(state({ filter: "a" }), ["space"]).state.filter).toBe("a ");
  });

  it("a control character is not text", () => {
    const start = state({ filter: "a" });
    expect(applyPickerKey(start, "\x1b", ITEMS).state).toBe(start);
    expect(applyPickerKey(start, "\x7f", ITEMS).state).toBe(start);
  });

  it("non-ASCII characters are typed", () => {
    expect(press(state(), ["é", "日"]).state.filter).toBe("é日");
  });

  it("the filter stops at PICKER_TEXT_MAX code points", () => {
    const full = state({ filter: "x".repeat(PICKER_TEXT_MAX) });
    expect(applyPickerKey(full, "y", ITEMS).state).toBe(full);
  });

  it("backspace removes one code point, never half a pair", () => {
    expect(press(state({ filter: "a😀", selectedId: "plot" }), ["backspace"]).state).toEqual({ filter: "a", selectedId: "" });
    const empty = state();
    expect(applyPickerKey(empty, "backspace", ITEMS).state).toBe(empty);
  });

  it("ctrl+u clears the filter", () => {
    expect(press(state({ filter: "abc", selectedId: "fit" }), ["ctrl+u"]).state).toEqual({ filter: "", selectedId: "" });
    const empty = state();
    expect(applyPickerKey(empty, "ctrl+u", ITEMS).state).toBe(empty);
  });
});

describe("moving", () => {
  it("down and up move one row and stop at the ends", () => {
    expect(press(state(), ["down"]).state.selectedId).toBe("video");
    expect(press(state(), ["down", "down", "down", "down"]).state.selectedId).toBe("plot");
    expect(press(state({ selectedId: "plot" }), ["up", "up", "up"]).state.selectedId).toBe("fit");
  });

  it("a move that stays returns the same object", () => {
    const first = state({ selectedId: "fit" });
    expect(applyPickerKey(first, "up", ITEMS).state).toBe(first);
    const last = state({ selectedId: "plot" });
    expect(applyPickerKey(last, "down", ITEMS).state).toBe(last);
  });

  it("moves count in the filtered rows", () => {
    const filtered = state({ filter: "fi" });
    // "fi": fit (title), plot ("figures")
    expect(press(filtered, ["down"]).state.selectedId).toBe("plot");
  });

  it("pageup and pagedown move PICKER_PAGE rows", () => {
    const rows = many(30);
    expect(press(state(), ["pagedown"], rows).state.selectedId).toBe(`r${PICKER_PAGE}`);
    expect(press(state({ selectedId: "r25" }), ["pageup"], rows).state.selectedId).toBe(`r${25 - PICKER_PAGE}`);
    expect(press(state({ selectedId: "r25" }), ["pagedown"], rows).state.selectedId).toBe("r29");
  });

  it("home and end", () => {
    expect(press(state({ selectedId: "video" }), ["end"]).state.selectedId).toBe("plot");
    expect(press(state({ selectedId: "video" }), ["home"]).state.selectedId).toBe("fit");
  });

  it("with no rows a move changes nothing", () => {
    const start = state({ filter: "nothing" });
    expect(applyPickerKey(start, "down", ITEMS).state).toBe(start);
    expect(applyPickerKey(start, "end", ITEMS).state).toBe(start);
  });
});

describe("effects", () => {
  it("enter chooses the selected row", () => {
    const start = state({ selectedId: "video" });
    const result = applyPickerKey(start, "enter", ITEMS);
    expect(result.state).toBe(start);
    expect(result.effect).toEqual({ kind: "choose", id: "video" });
    expect(applyPickerKey(state(), "enter", ITEMS).effect).toEqual({ kind: "choose", id: "fit" });
  });

  it("enter with no row does nothing", () => {
    const start = state({ filter: "nothing" });
    const result = applyPickerKey(start, "enter", ITEMS);
    expect(result.state).toBe(start);
    expect(result.effect).toBeUndefined();
  });

  it("escape clears a filter first, then closes", () => {
    const result = press(state({ filter: "fit", selectedId: "fit" }), ["escape"]);
    expect(result.state).toEqual({ filter: "", selectedId: "" });
    expect(result.effect).toBeUndefined();
    const empty = state();
    const closed = applyPickerKey(empty, "escape", ITEMS);
    expect(closed.state).toBe(empty);
    expect(closed.effect).toEqual({ kind: "close" });
  });

  it("f5 refreshes", () => {
    const start = state();
    const result = applyPickerKey(start, "f5", ITEMS);
    expect(result.state).toBe(start);
    expect(result.effect).toEqual({ kind: "refresh" });
  });

  it("any other chord does nothing", () => {
    const start = state();
    for (const chord of ["ctrl+x", "f2", "tab", "left", "constructor", "toString"]) {
      const result = applyPickerKey(start, chord, ITEMS);
      expect(result.state).toBe(start);
      expect(result.effect).toBeUndefined();
    }
  });

  it("a chord named like an object key keeps the selection (integrator review)", () => {
    const start = state({ selectedId: "video" });
    expect(applyPickerKey(start, "constructor", ITEMS).state).toBe(start);
  });
});
