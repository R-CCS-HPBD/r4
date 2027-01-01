/**
 * ChatTabStrip live render pins: the overflow marquee must actually paint a
 * moved window on the ACTIVE tab after the dwell (the "scrolling is not
 * realized" report, 2026-09-30) — background tabs ellipsize instead.
 */

import { beforeEach, describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { ChatTabStrip, stripHint, stripTabCap } from "../src/components/chat-tab-strip";
import { MARQUEE_DEFAULTS, marqueeMarkedSlice, marqueeOffset } from "../src/lib/marquee";
import { actions, workspace } from "../src/stores";
import { resetTabsRegistryForTests } from "../src/tabs/registry";

beforeEach(() => {
  resetTabsRegistryForTests();
  actions.resetWorkspace();
});

describe("ChatTabStrip live render", () => {
  it("active overflow title moves after the dwell; background ellipsizes", async () => {
    const longTitle = "alpha beta gamma delta epsilon zeta eta theta iota kappa";
    actions.tabCreate({ sessionId: "bg", title: longTitle });
    actions.tabCreate({ sessionId: "fg", title: longTitle });
    // Active = second tab. First tab is background → static ellipsis.
    const setup = await testRender(() => <ChatTabStrip />, { width: 80, height: 4 });
    await setup.renderOnce();
    const frame0 = setup.captureCharFrame();
    // Tab 1 = the boot tab (fallback title); tabs 2/3 carry the long name.
    expect(frame0).toContain("2:alpha beta");
    expect(frame0).toContain("3:alpha beta");
    // Background tab ellipsizes; active tab shows the window start.
    const cell = (frame: string, ordinal: number): string =>
      new RegExp(`${ordinal}:([^×\\n]+)`, "u").exec(frame)?.[1] ?? "";
    // Both rest at the title's start with the cut marked (UX review
    // 2026-12-30, tui-classic-persona-22: no cell may read as another title).
    expect(cell(frame0, 2)).toMatch(/^alpha beta.*…$/);
    expect(cell(frame0, 3)).toMatch(/^alpha beta.*…$/);
    // Wait past the dwell (3 s) + a few ticks: the ACTIVE window must move,
    // and a window that left the start says so with a leading "…".
    await Bun.sleep(3700);
    await setup.renderOnce();
    const frame1 = setup.captureCharFrame();
    expect(cell(frame1, 3)).not.toBe(cell(frame0, 3));
    expect(cell(frame1, 3).startsWith("…")).toBe(true);
    // Background cell unchanged (still-tier: only the active tab animates).
    expect(cell(frame1, 2)).toBe(cell(frame0, 2));
    setup.renderer.destroy();
  }, 10_000);

  it("short titles never animate (stillness gate)", async () => {
    const setup = await testRender(() => <ChatTabStrip />, { width: 120, height: 4 });
    await setup.renderOnce();
    const frame0 = setup.captureCharFrame();
    await Bun.sleep(700);
    const frame1 = setup.captureCharFrame();
    expect(frame1).toBe(frame0);
    setup.renderer.destroy();
  });

  // tabs-sessions#9 (2026-10-21): the per-tab cap left out each cell's
  // paddingLeft and the row gaps, the row overflowed by ~2 columns per tab,
  // and the squeeze clipped the `N:` colon and the clickable ×.
  for (const [width, counts] of [[70, [3, 5, 8]], [120, [5, 8]]] as const) {
    for (const count of counts) {
      it(`every cell keeps N: and × at ${width} columns with ${count} tabs`, async () => {
        const names = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];
        actions.setTabMeta(workspace.chatTabs[0]!.id, { title: `${names[0]} topic question` });
        for (let i = 1; i < count; i++) actions.tabCreate({ title: `${names[i]} topic question` });
        const setup = await testRender(() => <ChatTabStrip />, { width, height: 3 });
        await setup.renderOnce();
        const row = setup.captureCharFrame().split("\n")[0]!;
        for (let i = 1; i <= count; i++) expect(row).toContain(`${i}:`);
        expect([...row].filter((c) => c === "×").length).toBe(count);
        expect(row).toContain("[+ new]");
        setup.renderer.destroy();
      });
    }
  }
});

// w3-tui item 2 (2026-10-21): the strip capped its cells from the DEFAULT
// dock estimate while the chat column follows the dragged pane width
// (paneWidthOverride) — with a wide dragged pane the row overflowed the
// column and the engine's squeeze cut titles mid-word with no ellipsis
// ("3:charl×" for "charlie topic question").
describe("ChatTabStrip in a dragged-pane chat column", () => {
  it("cells size to the dragged chat column: titles ellipsize, never cut silently", async () => {
    const { Shell } = await import("../src/layout/shell");
    const { setWorkspace } = await import("../src/stores");
    const names = ["alpha", "bravo", "charlie", "delta", "echo"];
    actions.setTabMeta(workspace.chatTabs[0]!.id, { title: `${names[0]} topic question` });
    for (let i = 1; i < names.length; i++) actions.tabCreate({ title: `${names[i]} topic question` });
    setWorkspace("paneView", "logs" as never);
    setWorkspace("paneWidthOverride", 80 as never);
    const setup = await testRender(() => <Shell />, { width: 140, height: 30 });
    await setup.renderOnce();
    await setup.renderOnce();
    await setup.renderOnce();
    const row = setup.captureCharFrame().split("\n").find((l) => l.includes("[+ new]")) ?? "";
    setup.renderer.destroy();
    expect([...row].filter((c) => c === "×").length).toBe(names.length);
    // Background tabs (the active, last one marquees its window instead).
    for (let i = 1; i < names.length; i++) {
      const cell = (new RegExp(`${i}:([^×]*)×`, "u").exec(row)?.[1] ?? "").trim();
      const full = `${names[i - 1]} topic question`;
      // Either the whole title or an honest ellipsis — never a silent cut.
      expect(cell === full || cell.endsWith("…")).toBe(true);
    }
  });
});

// c2-tui (2026-10-21): the marquee and the ellipsis cut titles by UTF-16
// code units. A Japanese title (two columns per glyph) came out twice the
// cell width; the text wrapped inside the one-row cell and the strip showed
// a random wrapped piece ("1:ください。", "1:：") padded with blanks. The
// window is measured in display columns now.
describe("ChatTabStrip wide-glyph titles", () => {
  const ja = "日本語のテキスト：地震波形を解析してください。漢字かなカナ混じり ECHO cjk";

  it("the active Japanese title shows its head, never a wrapped tail piece", async () => {
    actions.setTabMeta(workspace.chatTabs[0]!.id, { title: ja });
    const setup = await testRender(() => <ChatTabStrip />, { width: 140, height: 3 });
    await setup.renderOnce();
    const row = setup.captureCharFrame().split("\n")[0]!;
    setup.renderer.destroy();
    const cell = (/1:(.*?)\[\+ new\]/u.exec(row)?.[1] ?? "").replace(/\s+/g, "");
    expect(cell.startsWith("日本語のテキスト：地震")).toBe(true);
  });

  it("a background Japanese title ellipsizes from its head", async () => {
    actions.setTabMeta(workspace.chatTabs[0]!.id, { title: ja });
    actions.tabCreate({ title: "short" });
    const setup = await testRender(() => <ChatTabStrip />, { width: 140, height: 3 });
    await setup.renderOnce();
    const row = setup.captureCharFrame().split("\n")[0]!;
    setup.renderer.destroy();
    const cell = (/1:(.*?)×/u.exec(row)?.[1] ?? "").replace(/\s+/g, "");
    expect(cell.startsWith("日本語のテキスト")).toBe(true);
    expect(cell.endsWith("…")).toBe(true);
  });

  it("marquee and ellipsis windows never paint wider than the cap", async () => {
    const { marqueeSlice, ellipsisSlice } = await import("../src/lib/marquee");
    for (const cap of [1, 2, 5, 9, 20]) {
      expect(Bun.stringWidth(ellipsisSlice(ja, cap))).toBeLessThanOrEqual(cap);
      for (let tick = 0; tick < 20_000; tick += 250) {
        expect(Bun.stringWidth(marqueeSlice(ja, cap, tick))).toBeLessThanOrEqual(cap);
      }
    }
    // The window still travels to the tail and a fitting title is untouched.
    const tails = new Set<string>();
    for (let tick = 0; tick < 20_000; tick += 250) tails.add(marqueeSlice(ja, 20, tick));
    expect([...tails].some((w) => w.endsWith("cjk"))).toBe(true);
    expect(marqueeSlice("漢字", 4, 999)).toBe("漢字");
    expect(ellipsisSlice("漢字", 4)).toBe("漢字");
  });
});

// UX review 2026-12-30, tui-classic-persona-22 and tui-classic-rubric-22: with
// a second tab the bar read "1:fx slow q×  2:hello two× [+ new]": the switch
// hint was gone at the moment it was needed, and the active tab differed by
// its background shade only.
describe("ChatTabStrip with several tabs (persona-22, rubric-22)", () => {
  it("brackets the active tab and keeps the switch keys on the row", async () => {
    actions.setTabMeta(workspace.chatTabs[0]!.id, { title: "fx slow q" });
    actions.tabCreate({ title: "hello two" });
    const setup = await testRender(() => <ChatTabStrip />, { width: 76, height: 3 });
    await setup.renderOnce();
    const row = setup.captureCharFrame().split("\n")[0]!;
    expect(row).toContain(" 1:fx slow q× ");
    expect(row).toContain("[2:hello two×]");
    expect(row).toContain("alt+←/→ switch");
    actions.tabActivate(workspace.chatTabs[0]!.id);
    await setup.renderOnce();
    const back = setup.captureCharFrame().split("\n")[0]!;
    expect(back).toContain("[1:fx slow q×]");
    expect(back).toContain(" 2:hello two× ");
    setup.renderer.destroy();
  });

  it("one tab has no brackets and the full hint", async () => {
    const setup = await testRender(() => <ChatTabStrip />, { width: 76, height: 3 });
    await setup.renderOnce();
    const row = setup.captureCharFrame().split("\n")[0]!;
    expect(row).toContain("1 tab · ctrl+n new · alt+←/→ switch");
    expect(row).not.toContain("[1:");
    setup.renderer.destroy();
  });

  it("a crowded strip drops the hint's word, never its keys", () => {
    expect(stripHint(120, 2)).toBe("alt+←/→ switch");
    expect(stripHint(70, 8)).toBe("alt+←/→");
    for (const [col, count] of [[70, 8], [70, 3], [120, 5], [44, 2]] as const) {
      expect(stripHint(col, count)).toContain("alt+←/→");
      expect(stripTabCap(col, count)).toBeGreaterThanOrEqual(4);
    }
  });

  it("the hint is whole at 70 columns with 8 tabs", async () => {
    for (let i = 1; i < 8; i++) actions.tabCreate({ title: `topic ${i} question` });
    const setup = await testRender(() => <ChatTabStrip />, { width: 70, height: 3 });
    await setup.renderOnce();
    const row = setup.captureCharFrame().split("\n")[0]!;
    expect(row).toContain("alt+←/→");
    expect(row).toContain("[8:");
    expect(row).toContain("×]");
    setup.renderer.destroy();
  });
});

// Review of the fix (2026-12-31): 8 tabs at 60 columns read
// "1:×  2:×  3:× … [7:×]  8:× [+ new]  alt+←/→": once the keys were priced
// in, no tab had a title column left.
describe("ChatTabStrip too crowded for its hint (persona-22)", () => {
  it("the hint goes before the last title column of every tab", async () => {
    expect(stripHint(60, 8)).toBe("");
    expect(stripHint(70, 8)).toBe("alt+←/→");
    expect(stripHint(60, 6)).toBe("alt+←/→");
    const names = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];
    actions.setTabMeta(workspace.chatTabs[0]!.id, { title: `${names[0]} topic` });
    for (let i = 1; i < 8; i++) actions.tabCreate({ title: `${names[i]} topic` });
    const setup = await testRender(() => <ChatTabStrip />, { width: 60, height: 3 });
    await setup.renderOnce();
    const row = setup.captureCharFrame().split("\n")[0]!;
    setup.renderer.destroy();
    for (let i = 1; i <= 8; i++) {
      // A title column (the name's first letter, or the cut's mark) in every cell.
      expect(row).toMatch(new RegExp(`${i}:[^×\\s]+×`, "u"));
    }
    expect([...row].filter((c) => c === "×").length).toBe(8);
    expect(row).toContain("[8:");
    expect(row).toContain("[+ new]");
    expect(row).not.toContain("alt+");
  });
});

describe("marquee rest state (persona-22)", () => {
  const title = "fixture session 0 with a descriptive name for the pane";
  it("rests at the start for most of a cycle", () => {
    expect(marqueeOffset(title.length, 24, 0)).toBe(0);
    expect(marqueeOffset(title.length, 24, MARQUEE_DEFAULTS.dwellMs - 1)).toBe(0);
    expect(MARQUEE_DEFAULTS.dwellMs).toBeGreaterThanOrEqual(3000);
  });

  it("marks every cut end, at every tick, within the cap", () => {
    for (let tick = 0; tick < 20_000; tick += 250) {
      const shown = marqueeMarkedSlice(title, 24, tick);
      expect(shown.length).toBeLessThanOrEqual(24);
      const off = marqueeOffset(title.length, 24, tick);
      expect(shown.startsWith("…")).toBe(off > 0);
      expect(shown.endsWith("…")).toBe(off < title.length - 24);
      if (off === 0) expect(shown.startsWith("fixture session 0")).toBe(true);
    }
    // The frame the review captured: the tail of the title, read as a title.
    const end = marqueeMarkedSlice(title, 24, MARQUEE_DEFAULTS.dwellMs + 60_000 / MARQUEE_DEFAULTS.pxPerSec);
    expect(end.startsWith("…")).toBe(true);
    expect(marqueeMarkedSlice("short", 24, 5000)).toBe("short");
  });
});
