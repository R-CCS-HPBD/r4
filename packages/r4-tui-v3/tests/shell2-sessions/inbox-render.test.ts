/** The Sessions inbox as rows of text (task s5-05). Acceptance at the unit
 * level: the page groups Needs you / Working / Recent and a blocked
 * session's row shows the pending question text. */

import { describe, expect, it } from "bun:test";
import { displayWidth } from "../../../r4-console-core/src/lib/markdown-wrap";
import { type Row, rowText, spansText } from "../../../r4-console-core/src/render/index";
import {
  FILTER_HINT,
  INBOX_MIN_WIDTH,
  ON_SCREEN,
  TITLE_MAX_WIDTH,
  TITLE_MIN_WIDTH,
  groupTitle,
  inboxFooterKeys,
  inboxLines,
  inboxPrompt,
  inboxRightText,
  inboxRowLine,
  inboxTitleWidth,
} from "../../src/shell2/sessions/inbox-render";
import type { InboxRow } from "../../src/shell2/sessions/types";
import { DAY, HOUR, SEC, T0, inboxState, row } from "./helpers";

const NOW = T0;

const ASKING = row("s1", {
  title: "fit residuals",
  group: "needsYou",
  state: "needsYou",
  open: true,
  current: true,
  counts: "1 running · 1 needs you",
  question: "reviewer › write results/fit.md?",
  detail: "4 turns",
  at: NOW - 21 * SEC,
});
const BUSY = row("s2", { title: "mouse", group: "working", state: "running", open: true, counts: "1 running", detail: "2 turns", at: NOW - HOUR });
const DONE = row("s3", { title: "old fit", group: "recent", state: "done", detail: "5 turns", at: NOW - 2 * HOUR });
const FAILED = row("s4", { title: "yield eval", group: "recent", state: "failed", detail: "failed · 1 turn", at: NOW - 4 * DAY });
const ROWS: readonly InboxRow[] = [ASKING, BUSY, DONE, FAILED];

function texts(rows: readonly Row[]): string[] {
  return rows.map(rowText);
}

function page(over: Partial<Parameters<typeof inboxLines>[0]> = {}): Row[] {
  return inboxLines({ rows: ROWS, state: inboxState(), width: 80, height: 12, now: NOW, ...over });
}

describe("inboxTitleWidth", () => {
  it("is the widest title inside its limits", () => {
    expect(inboxTitleWidth(ROWS, 80)).toBe(13);
    expect(inboxTitleWidth([row("a", { title: "ab" })], 80)).toBe(TITLE_MIN_WIDTH);
    expect(inboxTitleWidth([], 80)).toBe(TITLE_MIN_WIDTH);
    expect(inboxTitleWidth([row("a", { title: "x".repeat(60) })], 200)).toBe(60);
    // 2026-12-25: beside a short detail a title has the free columns; a long
    // question leaves it a third of the width, at most `TITLE_MAX_WIDTH`.
    const title = "x".repeat(60);
    expect(inboxTitleWidth([row("a", { title, detail: "2 turns" })], 70)).toBe(70 - 9 - 7);
    expect(inboxTitleWidth([row("a", { title, question: "q".repeat(90), counts: "1 running · 1 needs you", group: "needsYou" })], 80)).toBe(26);
    expect(inboxTitleWidth([row("a", { title, question: "q".repeat(90), counts: "c".repeat(60), group: "needsYou" })], 120)).toBe(TITLE_MAX_WIDTH);
    expect(inboxTitleWidth([row("a", { title: "x".repeat(60) })], 12)).toBe(TITLE_MIN_WIDTH);
  });

  it("counts columns, not characters", () => {
    expect(inboxTitleWidth([row("a", { title: "残差の当てはめ" })], 80)).toBe(14);
  });
});

describe("inboxRightText", () => {
  it("a session that asks: counts, then how long it waits", () => {
    expect(inboxRightText({ ...ASKING, current: false }, NOW)).toBe("1 running · 1 needs you · waiting 21s");
    expect(inboxRightText(ASKING, NOW)).toBe(`1 running · 1 needs you · ${ON_SCREEN} · waiting 21s`);
    expect(inboxRightText({ ...ASKING, current: false, at: undefined }, NOW)).toBe("1 running · 1 needs you");
  });

  it("a session that works: its counts, no time", () => {
    expect(inboxRightText(BUSY, NOW)).toBe("1 running");
    expect(inboxRightText({ ...BUSY, counts: "" }, NOW)).toBe("");
    expect(inboxRightText({ ...BUSY, current: true }, NOW)).toBe(`1 running · ${ON_SCREEN}`);
  });

  it("a recent session: when it last moved, never counts", () => {
    expect(inboxRightText(DONE, NOW)).toBe("2h ago");
    expect(inboxRightText(FAILED, NOW)).toBe("4d ago");
    expect(inboxRightText({ ...DONE, counts: "3 running" }, NOW)).toBe("2h ago");
    expect(inboxRightText({ ...DONE, current: true }, NOW)).toBe(`${ON_SCREEN} · 2h ago`);
    expect(inboxRightText({ ...DONE, at: undefined }, NOW)).toBe("");
  });
});

describe("inboxRowLine", () => {
  const opts = { selected: false, width: 80, now: NOW, titleWidth: 13 };

  it("a recent row: glyph, title column, detail, time at the right edge", () => {
    const made = inboxRowLine(DONE, opts);
    expect(spansText(made.spans)).toBe(`   ✓ old fit        5 turns${" ".repeat(47)}2h ago`);
    expect(displayWidth(spansText(made.spans))).toBe(80);
    expect(made.region).toBe("thread");
    expect(made.id).toBe("session:s3");
  });

  it("the selected row has the focus bar in column 2", () => {
    const text = spansText(inboxRowLine(DONE, { ...opts, selected: true }).spans);
    expect(text.startsWith(" ▌ ✓ old fit")).toBe(true);
    expect(displayWidth(text)).toBe(80);
  });

  it("a row that asks shows the question, not the detail", () => {
    const text = spansText(inboxRowLine({ ...ASKING, current: false }, { ...opts, width: 100 }).spans);
    expect(text.startsWith("   ? fit residuals  reviewer › write results/fit.md?")).toBe(true);
    expect(text.endsWith("1 running · 1 needs you · waiting 21s")).toBe(true);
    expect(text).not.toContain("4 turns");
    expect(displayWidth(text)).toBe(100);
  });

  it("styles: the glyph by state, the detail dim, the right side dim, the current title bold", () => {
    const made = inboxRowLine(FAILED, opts);
    expect(made.spans.find((one) => one.text === "✗")?.style).toBe("failed");
    expect(made.spans.find((one) => one.text === "failed · 1 turn")?.style).toBe("dim");
    expect(made.spans.at(-1)).toEqual({ text: "4d ago", style: "dim" });
    expect(made.spans.find((one) => one.text === "yield eval")?.style).toBeUndefined();
    const here = inboxRowLine({ ...DONE, current: true }, opts);
    expect(here.spans.find((one) => one.text === "old fit")?.style).toBe("bold");
    const asking = inboxRowLine(ASKING, { ...opts, width: 120 });
    expect(asking.spans.find((one) => one.text === ASKING.question)?.style).toBeUndefined();
    expect(asking.spans.find((one) => one.text === "?")?.style).toBe("needsYou");
    const picked = inboxRowLine(DONE, { ...opts, selected: true });
    expect(picked.spans.find((one) => one.text === "▌")?.style).toBe("bold");
  });

  it("a long title is cut to the title column", () => {
    const text = spansText(inboxRowLine({ ...DONE, title: "a very long session title indeed" }, opts).spans);
    expect(text.startsWith("   ✓ a very long…   5 turns")).toBe(true);
  });

  it("a narrow row keeps the right side whole and cuts the left", () => {
    const text = spansText(inboxRowLine({ ...ASKING, current: false }, { ...opts, width: 60 }).spans);
    expect(displayWidth(text)).toBe(60);
    expect(text.endsWith(" 1 running · 1 needs you · waiting 21s")).toBe(true);
    expect(text).toContain("…");
  });

  it("a row with no right side is not padded", () => {
    const made = inboxRowLine(row("x", { title: "plain", state: "waiting" }), opts);
    expect(spansText(made.spans).trimEnd()).toBe("   ◦ plain");
    expect(rowText(made)).toBe("   ◦ plain");
  });

  it("uses the ASCII glyph set when asked", () => {
    const text = spansText(inboxRowLine(DONE, { ...opts, glyphs: { ascii: true } }).spans);
    expect(text.startsWith("   + old fit")).toBe(true);
  });

  it("the spinner frame of a running row comes from the glyph options", () => {
    const first = spansText(inboxRowLine(BUSY, { ...opts, glyphs: { spinnerFrame: 0 } }).spans);
    const second = spansText(inboxRowLine(BUSY, { ...opts, glyphs: { spinnerFrame: 1 } }).spans);
    expect(first.startsWith("   ⠋ mouse")).toBe(true);
    expect(second.startsWith("   ⠙ mouse")).toBe(true);
  });
});

describe("groupTitle and inboxPrompt", () => {
  it("a group title is bold and names its count", () => {
    expect(groupTitle("needsYou", 2)).toEqual({ region: "thread", spans: [{ text: " NEEDS YOU (2)", style: "bold" }] });
    expect(rowText(groupTitle("working", 1))).toBe(" WORKING (1)");
    expect(rowText(groupTitle("recent", 12))).toBe(" RECENT (12)");
  });

  it("the prompt shows the hint, the filter, or the name being typed", () => {
    expect(inboxPrompt(inboxState(), 80)).toEqual({ region: "thread", spans: [{ text: " › ", style: "bold" }, { text: FILTER_HINT, style: "dim" }] });
    expect(inboxPrompt(inboxState({ filter: "fit" }), 80)).toEqual({ region: "thread", spans: [{ text: " › ", style: "bold" }, { text: "fit" }] });
    expect(inboxPrompt(inboxState({ filter: "fit", rename: "new name" }), 80)).toEqual({
      region: "thread",
      spans: [{ text: " rename › ", style: "bold" }, { text: "new name" }],
    });
    expect(rowText(inboxPrompt(inboxState({ rename: "" }), 80))).toBe(" rename ›");
  });

  it("the prompt is cut to the width", () => {
    const made = inboxPrompt(inboxState({ filter: "x".repeat(200) }), 30);
    expect(displayWidth(spansText(made.spans))).toBe(30);
    // Lane ux (2026-12-04): the end of the typing stays on screen (`fitTail`).
    expect(spansText(made.spans)).toBe(` › …${"x".repeat(26)}`);
    const wide = inboxPrompt(inboxState({ rename: `${"名".repeat(40)}end` }), 30);
    expect(displayWidth(spansText(wide.spans))).toBeLessThanOrEqual(30);
    expect(spansText(wide.spans).startsWith(" rename › …")).toBe(true);
    expect(spansText(wide.spans).endsWith("名end")).toBe(true);
  });

  it("the footer names the keys of the mode", () => {
    // Lane ux (2026-12-04): Ctrl+N and Ctrl+E only toast, so they are not named.
    expect(inboxFooterKeys(inboxState())).toEqual(["enter open", ". actions", "esc close"]);
    expect(inboxFooterKeys(inboxState()).join(" ")).not.toMatch(/\^N|\^E/u);
    expect(inboxFooterKeys(inboxState({ rename: "x" }))).toEqual(["enter rename", "esc cancel"]);
    // Esc empties a filter first; with no row there is nothing to open or rename.
    expect(inboxFooterKeys(inboxState({ filter: "fit" }))).toEqual(["enter open", ". actions", "esc clear"]);
    expect(inboxFooterKeys(inboxState(), { rows: 0 })).toEqual(["esc close"]);
    // After a read that failed F5 asks again.
    expect(inboxFooterKeys(inboxState(), { rows: 2, failed: true })).toEqual(["enter open", "f5 retry", "esc close"]);
    expect(inboxFooterKeys(inboxState(), { rows: 0, failed: true })).toEqual(["f5 retry", "esc close"]);
  });
});

describe("inboxLines", () => {
  it("draws the page of the plan: three groups, the question, the prompt last", () => {
    expect(texts(page({ width: 110 }))).toEqual([
      " NEEDS YOU (1)",
      ` ▌ ? fit residuals  reviewer › write results/fit.md?${" ".repeat(9)}1 running · 1 needs you · on screen · waiting 21s`,
      " WORKING (1)",
      `   ⠋ mouse          2 turns${" ".repeat(74)}1 running`,
      " RECENT (2)",
      `   ✓ old fit        5 turns${" ".repeat(77)}2h ago`,
      `   ✗ yield eval     failed · 1 turn${" ".repeat(69)}4d ago`,
      "",
      "",
      "",
      "",
      " › type to filter",
    ]);
  });

  it("has exactly `height` rows of region thread, none wider than the width", () => {
    for (const [width, height] of [[80, 24], [120, 40], [40, 6], [20, 3], [180, 50]] as const) {
      const made = page({ width, height });
      expect(made).toHaveLength(height);
      expect(made.every((one) => one.region === "thread")).toBe(true);
      for (const one of made) expect(displayWidth(spansText(one.spans))).toBeLessThanOrEqual(width);
    }
  });

  it("selects the first row when nothing is selected, else the selected id", () => {
    const first = texts(page());
    expect(first.filter((text) => text.startsWith(" ▌"))).toHaveLength(1);
    expect(first[1]?.startsWith(" ▌ ? fit residuals")).toBe(true);
    const third = texts(page({ state: inboxState({ selectedId: "s3" }) }));
    expect(third.filter((text) => text.startsWith(" ▌"))).toHaveLength(1);
    expect(third[5]?.startsWith(" ▌ ✓ old fit")).toBe(true);
    const gone = texts(page({ state: inboxState({ selectedId: "nope" }) }));
    expect(gone[1]?.startsWith(" ▌ ? fit residuals")).toBe(true);
  });

  it("leaves out a group with no rows", () => {
    const made = texts(page({ rows: [DONE, FAILED], height: 5 }));
    expect(made).toEqual([" RECENT (2)", ` ▌ ✓ old fit     5 turns${" ".repeat(50)}2h ago`, `   ✗ yield eval  failed · 1 turn${" ".repeat(42)}4d ago`, "", " › type to filter"]);
  });

  it("says so when there is no session, or none matches", () => {
    expect(texts(page({ rows: [], height: 3 }))).toEqual([" · no sessions yet", "", " › type to filter"]);
    const filtered = page({ rows: [], height: 3, state: inboxState({ filter: "zebra" }) });
    expect(texts(filtered)).toEqual([' · no session matches "zebra" · esc clears', "", " › zebra"]);
    expect(filtered[0]?.spans.filter((one) => one.text.trim() !== "").every((one) => one.style === "dim")).toBe(true);
  });

  it("the read of the list has one state row (lane ux, 2026-12-04)", () => {
    const loading = page({ rows: [], height: 3, status: { kind: "loading" } });
    expect(texts(loading)[0]).toBe(" ⠋ loading…");
    const failed = page({ rows: [], height: 3, status: { kind: "error", text: "bridge timeout", retry: "f5 retry" } });
    expect(texts(failed)[0]).toBe(" ✗ failed: bridge timeout · f5 retry");
    // Rows of an older read stay under the notice; the selection is a session.
    const stale = texts(page({ rows: [DONE], height: 5, status: { kind: "stale", text: "bridge timeout", retry: "f5 retry" } }));
    expect(stale[0]).toBe(" ◦ stale: bridge timeout · f5 retry");
    expect(stale[1]).toBe(" RECENT (1)");
    expect(stale[2]?.startsWith(" ▌ ✓ old fit")).toBe(true);
  });

  it("a session older than a week shows its local date, not a slice of UTC", () => {
    const old = row("old", { group: "recent", state: "done", title: "old fit", at: Date.UTC(2026, 10, 1, 20, 0, 0) });
    const at = (tzOffsetMin: number) => texts(inboxLines({ rows: [old], state: inboxState({ selectedId: "old" }), width: 80, height: 4, now: NOW, tzOffsetMin }))[1] ?? "";
    expect(at(0).endsWith("Nov 1")).toBe(true);
    expect(at(540).endsWith("Nov 2")).toBe(true);
  });

  it("a long body is a window around the selected row", () => {
    const rows = Array.from({ length: 30 }, (_, index) => row(`r${index}`, { title: `session ${index}` }));
    const at = (selectedId: string) => texts(inboxLines({ rows, state: inboxState({ selectedId }), width: 80, height: 11, now: NOW }));
    // body: 1 title + 30 rows = 31 lines; room 10; start = clamp(selectedLine - 5, 0, 21)
    const top = at("r0");
    expect(top).toHaveLength(11);
    expect(top[0]).toBe(" RECENT (30)");
    expect(top[1]).toBe(" ▌ ✓ session 0");
    expect(top[9]).toBe("   ✓ session 8");
    expect(top[10]).toBe(" › type to filter");
    const middle = at("r14");
    expect(middle[0]).toBe("   ✓ session 9");
    expect(middle[5]).toBe(" ▌ ✓ session 14");
    expect(middle[9]).toBe("   ✓ session 18");
    const bottom = at("r29");
    expect(bottom[0]).toBe("   ✓ session 20");
    expect(bottom[9]).toBe(" ▌ ✓ session 29");
    expect(bottom[10]).toBe(" › type to filter");
  });

  it("small heights: nothing, the prompt alone, one body row", () => {
    expect(page({ height: 0 })).toEqual([]);
    expect(page({ height: -3 })).toEqual([]);
    expect(texts(page({ height: 1 }))).toEqual([" › type to filter"]);
    expect(texts(page({ height: 2, state: inboxState({ selectedId: "s3" }) }))[0]?.startsWith(" ▌ ✓ old fit")).toBe(true);
  });

  it("a width below the minimum is drawn at the minimum", () => {
    const narrow = page({ width: 5 });
    const atMin = page({ width: INBOX_MIN_WIDTH });
    expect(texts(narrow)).toEqual(texts(atMin));
  });

  it("the prompt row follows the page state", () => {
    expect(texts(page({ state: inboxState({ filter: "fit" }) })).at(-1)).toBe(" › fit");
    expect(texts(page({ state: inboxState({ rename: "new name" }) })).at(-1)).toBe(" rename › new name");
  });

  it("passes the glyph options to the rows", () => {
    const made = texts(page({ glyphs: { ascii: true } }));
    expect(made[3]?.startsWith("   * mouse")).toBe(true);
    expect(made[5]?.startsWith("   + old fit")).toBe(true);
  });

  it("is pure: the same input gives the same rows and the input is not changed", () => {
    const rows = Object.freeze(ROWS.map((one) => Object.freeze({ ...one })));
    const state = Object.freeze(inboxState({ selectedId: "s2" }));
    const input = { rows, state, width: 90, height: 10, now: NOW };
    expect(inboxLines(input)).toEqual(inboxLines(input));
  });
});
