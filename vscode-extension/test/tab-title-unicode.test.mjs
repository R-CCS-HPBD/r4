import assert from "node:assert/strict";
import { test } from "node:test";
import { TAB_TITLE_MAX, tabTitle } from "../src/bridge/tab-title.ts";

function assertWellFormed(title) {
  for (const character of title) {
    const codePoint = character.codePointAt(0);
    assert.ok(codePoint < 0xd800 || codePoint > 0xdfff, `lone surrogate in ${JSON.stringify(title)}`);
  }
}

test("truncates at an astral-character boundary without a lone surrogate", () => {
  const prefix = "A".repeat(26);
  const truncated = tabTitle(`${prefix}😀xy`, "");

  assert.equal(truncated, `${prefix}😀…`);
  assert.equal([...truncated].length, TAB_TITLE_MAX);
  assertWellFormed(truncated);
});

test("keeps an astral character that fits within the code-point limit", () => {
  const prefix = "A".repeat(26);
  const title = tabTitle(`${prefix}😀x`, "");

  assert.equal(title, `${prefix}😀x`);
  assert.equal([...title].length, TAB_TITLE_MAX);
  assertWellFormed(title);
});

test("preserves ASCII truncation, the placeholder, and status marks", () => {
  assert.equal(tabTitle("A".repeat(40), ""), `${"A".repeat(27)}…`);
  assert.equal(tabTitle("Session 2026-11-01 10:00", ""), "R4 chat");
  assert.equal(tabTitle("", "●"), "● R4 chat");
  assert.equal(tabTitle("A".repeat(40), "!"), `! ${"A".repeat(27)}…`);
});
