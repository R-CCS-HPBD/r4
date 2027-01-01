/**
 * The R4 logo of the idle welcome (shell2 parity, maintainer 2026-12-04):
 * the art, its ASCII twin, the budget that drops it, the tagline with the
 * version, the `/tour` hint, the offline row and the `/statusline` footer
 * segment. Without `ui.brand` the welcome is the one of before.
 */

import { describe, expect, test } from "bun:test";

import {
  R4_LOGO,
  R4_LOGO_ASCII,
  type RecentSession,
  type ThreadUi,
  brandLines,
  linesText,
  makeCtx,
  renderLines,
  renderText,
  rowText,
  welcomeLines,
} from "../../src/render";
import { Log, T0, idleNew, idleNewBrand } from "./fixtures";

const BLOCK_TOP = "██████╗ ██╗  ██╗";
const ASCII_ROW = "|  _ \\| || |";

function welcome(width: number, ui: ThreadUi): string {
  const { view } = idleNew();
  return linesText(welcomeLines(makeCtx(view, width, ui))).join("\n");
}

describe("the logo art", () => {
  test("six rows of block letters, 16 columns; the ASCII twin is 5x14 and printable ASCII", () => {
    expect(R4_LOGO).toHaveLength(6);
    expect(R4_LOGO[0]).toBe(BLOCK_TOP);
    for (const row of R4_LOGO) expect([...row]).toHaveLength(16);
    expect(R4_LOGO_ASCII).toHaveLength(5);
    for (const row of R4_LOGO_ASCII) {
      expect(row).toHaveLength(14);
      expect(row).toMatch(/^[\x20-\x7e]+$/);
    }
  });
});

describe("welcomeLines with ui.brand", () => {
  const brand = { version: "0.3.0" };
  const recent = idleNew().ui.recent as readonly RecentSession[];

  test.each([80, 120])("the block logo, the tagline with the version and /tour at %i columns", (width) => {
    const text = welcome(width, { brand, height: 40, recent });
    expect(text).toContain(BLOCK_TOP);
    expect(text).toContain("Research Companion Console · v0.3.0");
    expect(text).toContain("New here? /tour");
    expect(text.indexOf(BLOCK_TOP)).toBeLessThan(text.indexOf("R4 · glm-5.3 via rccs"));
  });

  test("ascii: the ASCII twin, and no character above U+007F in the art", () => {
    const { view, ui } = idleNewBrand({ ascii: true });
    const art = linesText(brandLines(makeCtx(view, 80, ui)));
    expect(art.join("\n")).toContain(ASCII_ROW);
    expect(art.slice(0, R4_LOGO_ASCII.length).join("")).toMatch(/^[\x00-\x7f]*$/);
    expect(welcome(80, { ...ui, ascii: true })).not.toContain("█");
  });

  test("the art is a span of style brand, the tagline dim", () => {
    const { view, ui } = idleNewBrand();
    const lines = brandLines(makeCtx(view, 80, ui));
    expect(lines[0]?.spans).toEqual([{ text: BLOCK_TOP, style: "brand" }]);
    expect(lines[R4_LOGO.length]?.spans[0]?.style).toBe("dim");
  });

  test("height 16 with 3 recent sessions: no art, the recent rows stay", () => {
    const text = welcome(80, { brand, height: 16, recent });
    expect(text).not.toContain("█");
    expect(text).not.toContain("Research Companion Console");
    expect(text).toContain("Recent in example");
    expect(text).toContain("yield eval");
  });

  test("a Thread column narrower than the art (avail 15): no art", () => {
    // width 19 leaves a Thread column of 16 (the minimum); the art needs 16.
    const ctx = makeCtx(idleNew().view, 19, { brand, height: 40 });
    expect(brandLines(ctx)).not.toEqual([]);
    const narrow = { ...ctx, avail: 15 };
    expect(brandLines(narrow)).toEqual([]);
  });

  test("an unknown height: no art", () => {
    expect(welcome(120, { brand, recent })).not.toContain("█");
  });

  test("the logo leaves with the welcome on the first message", () => {
    const { view, ui } = idleNewBrand();
    expect(renderText(view, 80, ui)).toContain(BLOCK_TOP);
    const first = new Log({ title: "" }).turn(0, "t1", "hello").view();
    const text = renderText(first, 80, ui);
    expect(text).not.toContain("█");
    expect(text).not.toContain("Research Companion Console");
  });
});

describe("without ui.brand the welcome is unchanged", () => {
  test("no art, no tagline, no /tour row", () => {
    const text = welcome(120, { height: 40, recent: idleNew().ui.recent ?? [] });
    expect(text).not.toContain("█");
    expect(text).not.toContain("Research Companion Console");
    expect(text).not.toContain("/tour");
  });
});

describe("offline", () => {
  test("the idle welcome says there is no backend and chat is off", () => {
    expect(welcome(80, { offline: true })).toContain("demo: no backend — /tour and /help work, chat is off");
    expect(welcome(80, {})).not.toContain("chat is off");
  });
});

describe("the /statusline footer segment", () => {
  const footer = (width: number, ui: ThreadUi): string => {
    const { view } = idleNew();
    return rowText(renderLines(view, width, ui).at(-1) as ReturnType<typeof renderLines>[number]);
  };

  test("after the model; absent without a statusline", () => {
    expect(footer(80, { statusline: "hi" })).toMatch(/^ glm-5\.3 · chat · ctx 0% · hi\s+\^K sessions · \? help$/);
    expect(footer(80, {})).not.toContain(" · hi");
  });

  test("cut to the footer budget: the row never exceeds the width, the keys stay", () => {
    const text = footer(80, { statusline: "x".repeat(200) });
    expect([...text].length).toBeLessThanOrEqual(80);
    expect(text).toContain("^K sessions");
    expect(text).toContain("…");
  });

  test("a toast wins over the statusline", () => {
    expect(footer(80, { statusline: "hi", toast: "saved" })).not.toContain(" · hi");
  });
});

// 2026-12-25: a recent title was cut at 28 columns on every width.
test("a recent session's title is whole where the row has room for it", () => {
  const title = "compare the residuals of the two velocity models";
  const recent = [{ title, state: "done" as const, detail: "3 turns", at: T0 - 60_000 }];
  expect(welcome(120, { height: 40, recent })).toContain(title);
  const narrow = welcome(60, { height: 40, recent });
  expect(narrow).toContain("compare the residuals of the");
  expect(narrow).toContain("3 turns");
});
