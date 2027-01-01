/**
 * The confirm stage of a card on a narrow or short terminal (review of UX
 * finding rubric-25, decision D1). `Yes, and do not ask again for shell
 * commands this session? enter confirms` is 73 columns: at 70x15, 70x16 and
 * 76x14 the dock had one row for its two, and the card read `… 2 more
 * lines` over `that tool then runs without asking · esc goes back`: it
 * asked for Enter without saying for what.
 */

import { describe, expect, it } from "bun:test";
import { displayWidth } from "../../../r4-console-core/src/lib/markdown-wrap";
import { rowText } from "../../../r4-console-core/src/render/index";
import { cardInner, confirmAsk, fittedConfirmAsk, wrapWords } from "../../src/shell2/dock/confirm";
import { dockFaceRows } from "../../src/shell2/dock/render";
import { shapeAsk } from "../../src/shell2/dock/shape";
import { CONFIRM_ALWAYS_KEYS, CONFIRM_KEYS, CONFIRM_REJECT } from "../../src/shell2/dock/types";
import { initialNav } from "../../src/shell2/state/nav";
import { type ScreenInput, composeScreen, screenRows } from "../../src/shell2/state/screen";
import { T0, approval, ctxOf, face, texts, viewWith } from "./helpers";

const view = viewWith({ asks: [approval()], blocks: 40 });
const shaped = shapeAsk(approval(), view);
const grant = face({ ask: shaped, stage: "confirm", selected: 1, pending: "always" });
const QUESTION = "Yes, and do not ask again for shell commands this session? enter confirms";

function dockAt(width: number, height: number, dock = grant): string[] {
  const input: ScreenInput = { view, width, height, now: T0 + 14_000, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [], dock };
  const screen = composeScreen(input);
  expect(screenRows(screen)).toHaveLength(height);
  return screen.dock.map((row) => rowText(row).trimEnd());
}

/** The words inside the card's border, as one line. */
const said = (rows: readonly string[]): string =>
  rows.slice(1, -1).map((row) => row.replace(/^ │ /u, "").replace(/ *│$/u, "").trim()).join(" ");

describe("the confirm stage of a standing grant keeps its question", () => {
  for (const [width, height] of [[70, 15], [70, 16], [76, 14], [60, 15], [50, 15], [40, 15], [40, 18]] as const) {
    it(`${width}x${height}: the whole question and what Enter does are on the card`, () => {
      const rows = dockAt(width, height);
      const words = said(rows);
      expect(words).toContain(QUESTION);
      expect(words).toContain(CONFIRM_ALWAYS_KEYS);
      expect(rows.join("\n")).not.toContain("more lines");
      // Broken between words, never inside one.
      expect(rows.join("\n")).not.toContain("↪");
      for (const row of rows) expect(displayWidth(row)).toBeLessThanOrEqual(width);
    });
  }

  it("80x24 is as it was: one row for the question, one under it", () => {
    const rows = dockAt(80, 24);
    expect(rows).toHaveLength(4);
    expect(rows[1]).toContain(`│ ${QUESTION}`);
    expect(rows[2]).toContain(CONFIRM_ALWAYS_KEYS);
  });

  it("with no room for both, the line under the question goes, not the question", () => {
    // 4 rows: the frame and two rows of body; the question needs both at 70.
    const rows = texts(dockFaceRows(grant, ctxOf(view, 70), 4));
    expect(said(rows)).toBe(QUESTION);
    // 3 rows: one row of body is the start of the question.
    const least = texts(dockFaceRows(grant, ctxOf(view, 70), 3));
    expect(least).toHaveLength(3);
    expect(least[1]).toContain("│ Yes, and do not ask again for shell commands this session? …");
    expect(least.join("\n")).not.toContain(CONFIRM_ALWAYS_KEYS);
  });

  it("the Thread keeps three rows under it on a short screen", () => {
    const input: ScreenInput = { view, width: 40, height: 12, now: T0 + 14_000, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [], dock: grant };
    const screen = composeScreen(input);
    expect(screen.thread.length).toBeGreaterThanOrEqual(3);
    expect(screen.dock.map((row) => rowText(row)).join("\n")).toContain("Yes, and do not ask again for");
  });
});

describe("the confirm stage of a reject", () => {
  const reject = face({ ask: shaped, stage: "confirm", selected: 0 });

  it("is two rows at every size, as before", () => {
    for (const [width, height] of [[80, 24], [70, 15], [40, 15]] as const) {
      const rows = dockAt(width, height, reject);
      expect(rows).toHaveLength(4);
      expect(said(rows)).toBe(`${CONFIRM_REJECT} ${CONFIRM_KEYS}`);
    }
  });

  it("confirmAsk changes neither the face nor the Ask", () => {
    const before = structuredClone(shaped);
    const whole = confirmAsk(grant, shaped, { width: 50 });
    expect(shaped).toEqual(before);
    expect(whole.options).toEqual([]);
    expect(whole.preview?.split("\n").every((line) => displayWidth(line) <= cardInner(50))).toBe(true);
    expect(fittedConfirmAsk(grant, shaped, ctxOf(view, 50), 99)).toEqual(whole);
    expect(fittedConfirmAsk(grant, shaped, ctxOf(view, 50), 4).reason).toBeUndefined();
  });
});

describe("wrapWords", () => {
  it("breaks at blanks; a word wider than the line stays whole", () => {
    expect(wrapWords("do not ask again", 10)).toEqual(["do not ask", "again"]);
    expect(wrapWords("a supercalifragilistic word", 8)).toEqual(["a", "supercalifragilistic", "word"]);
    expect(wrapWords("", 8)).toEqual([]);
    expect(wrapWords("one", 80)).toEqual(["one"]);
  });

  it("cardInner is the core's card less its border", () => {
    expect([cardInner(80), cardInner(40), cardInner(200), cardInner(10)]).toEqual([74, 34, 96, 20]);
  });
});
