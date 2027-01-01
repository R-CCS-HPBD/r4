/** The footer-key vocabulary of shell2 (`src/shell2/keys-vocab.ts`, lane ux 2026-12-04). */

import { describe, expect, it } from "bun:test";
import { FOOTER_KEYS_MAX, KEY, TERSE_CARD_PAGE, choiceKeys, escKey, footerKeys, helpKey, terseKey } from "../../src/shell2/keys-vocab";

describe("the vocabulary", () => {
  it("every label is a key and one word for what it does", () => {
    for (const label of Object.values(KEY)) expect(label).toMatch(/^\S+(?: \S+)? [a-z]+$/u);
  });

  it("no two entries print the same label", () => {
    const labels = Object.values(KEY);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("F5 is reload, and retry only where a read failed", () => {
    expect(KEY.reload).toBe("f5 reload");
    expect(KEY.retry).toBe("f5 retry");
  });
});

describe("escKey", () => {
  it("says where Esc goes: clear a filter, back in a stack, close at the top", () => {
    expect(escKey()).toBe("esc close");
    expect(escKey({ depth: 1 })).toBe("esc close");
    expect(escKey({ depth: 2 })).toBe("esc back");
    expect(escKey({ depth: 3, filter: "fit" })).toBe("esc clear");
    expect(escKey({ filter: "" })).toBe("esc close");
  });
});

describe("helpKey", () => {
  it("names the key that opens help for the focus, or none", () => {
    expect(helpKey("composer")).toBe("? help");
    expect(helpKey("typing")).toBe("f1 help");
    expect(helpKey("none")).toBe("");
  });
});

describe("footerKeys", () => {
  it("drops blanks and keeps at most three, the last (Esc) always", () => {
    expect(footerKeys(["", KEY.reload, KEY.close])).toEqual(["f5 reload", "esc close"]);
    expect(footerKeys([KEY.open, KEY.actions, KEY.reload, KEY.renameSession, KEY.close])).toEqual(["enter open", ". actions", "esc close"]);
    expect(footerKeys([KEY.open, KEY.actions, KEY.close])).toHaveLength(FOOTER_KEYS_MAX);
    expect(footerKeys([])).toEqual([]);
  });
});

describe("choiceKeys", () => {
  it("only 1 to 9 answer by digit", () => {
    expect(choiceKeys(0)).toBe("1 or enter");
    expect(choiceKeys(1)).toBe("1 or enter");
    expect(choiceKeys(3)).toBe("1-3 or ↑↓ enter");
    expect(choiceKeys(12)).toBe("1-9 or ↑↓ enter");
  });
});

// UX review 2026-12-30, decision D1: fewer words, not fewer keys.
describe("terseKey", () => {
  it("writes enter as ↵ and leaves `or` out; the key stays named", () => {
    expect(terseKey(choiceKeys(3))).toBe("1-3 ↑↓ ↵");
    expect(terseKey(choiceKeys(1))).toBe("1 ↵");
    expect(terseKey(KEY.confirm)).toBe("↵ confirm");
    expect(terseKey(KEY.approveOnce)).toBe("↵ approve once");
    expect(terseKey(KEY.reject)).toBe("esc reject");
    expect(KEY.cardPage.startsWith(TERSE_CARD_PAGE)).toBe(true);
  });

  // Review of slice 1 (round 2): `--ascii` drew `1-3 ^v ↵`, the one mark
  // the ASCII set does not map, for the key that confirms.
  it("in the ASCII set Enter stays a word", () => {
    expect(terseKey(choiceKeys(3), true)).toBe("1-3 ↑↓ enter");
    expect(terseKey(KEY.confirm, true)).toBe("enter confirm");
    expect(terseKey(KEY.approveOnce, true)).toBe("enter approve once");
  });
});
