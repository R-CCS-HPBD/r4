/** lib/type-ahead.ts: the keys typed while the conversation the user
 * asked for is not on screen yet (UX review 2026-12-30,
 * web-next-persona-03, decision D3). */

import { describe, expect, test } from "vitest";

import { type AheadPress, aheadStep } from "../../src/lib/type-ahead";

/** Type `keys` one after the other; the kept text, and what was passed on. */
function typed(keys: readonly (string | AheadPress)[]): { text: string; passed: string[]; ended: boolean } {
  let text = "";
  const passed: string[] = [];
  for (const key of keys) {
    const press = typeof key === "string" ? { key } : key;
    const step = aheadStep(text, press);
    if (step.kind === "end") return { text, passed, ended: true };
    if (step.kind === "keep") text = step.text;
    else passed.push(press.key);
  }
  return { text, passed, ended: false };
}

describe("aheadStep", () => {
  test("a sentence is kept whole, spaces included: no key reaches the button under the focus", () => {
    expect(typed([..."Compare residuals for ST01 and ST17"])).toEqual({ text: "Compare residuals for ST01 and ST17", passed: [], ended: false });
  });

  test("a space before any other character is kept from the button and dropped", () => {
    expect(aheadStep("", { key: " " })).toEqual({ kind: "keep", text: "" });
    expect(typed([" ", " ", "a", " ", "b"]).text).toBe("a b");
    // The conversation took "a": the space that follows is not a first one.
    expect(aheadStep("", { key: " " }, true)).toEqual({ kind: "keep", text: " " });
  });

  test("Backspace takes the last kept character; Enter with text kept presses nothing and sends nothing", () => {
    expect(typed(["a", "b", "Backspace", "c"])).toEqual({ text: "ac", passed: [], ended: false });
    expect(aheadStep("ab", { key: "Enter" })).toEqual({ kind: "keep", text: "ab" });
    expect(aheadStep("", { key: "Enter" })).toEqual({ kind: "pass" });
    expect(aheadStep("", { key: "Backspace" })).toEqual({ kind: "pass" });
  });

  test("Tab and Escape end the keeping: the user moved on", () => {
    expect(typed(["a", "Tab", "b"])).toEqual({ text: "a", passed: [], ended: true });
    expect(aheadStep("a", { key: "Escape" })).toEqual({ kind: "end" });
  });

  test("chords, keys of an IME composition and keys that are not characters are left alone", () => {
    const left: AheadPress[] = [
      { key: "k", ctrl: true },
      { key: "v", meta: true },
      { key: "t", alt: true },
      { key: "a", composing: true },
      { key: "ArrowDown" },
      { key: "F5" },
      { key: "Shift" },
    ];
    for (const press of left) expect(aheadStep("kept", press)).toEqual({ kind: "pass" });
  });
});
