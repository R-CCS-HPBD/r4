/**
 * The focused row's detail lines under the Tasks list (2026-12-24,
 * next-shell parity wave, lane teams): `tasks/detail.ts`, and where
 * `panel.ts` and `side.ts` put them. Before: a row was all there was, and
 * at 80 columns it cuts a title after twenty characters.
 */

import { describe, expect, test } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { sectionRows, taskSections } from "../../../r4-console-core/src/tasks/index";
import { DETAIL_MAX, DETAIL_MIN_HEIGHT, detailLines, detailRoom } from "../../src/shell2/tasks/detail";
import { detailRows } from "../../src/shell2/tasks/panel";
import { initialSide, openSide, sideFrame, sideKey } from "../../src/shell2/tasks/side";
import { NOW, scenario } from "./fixtures";

const STATE = scenario();
const ROWS = sectionRows(taskSections(STATE, { now: NOW, focusSid: "s1" }));
const row = (id: string) => ROWS.find((ref) => ref.section !== "needs" && ref.node.task.id === id);

describe("detailLines", () => {
  test("a Task: its title whole, then what it is and what it does now, wrapped, never over the width", () => {
    const lines = detailLines(row("teamup:paper-review"), 44);
    expect(lines[0]).toEqual({ text: " paper-review", dim: false });
    expect(lines.slice(1).every((line) => line.dim)).toBe(true);
    expect(lines.slice(1).map((line) => line.text).join("")).toContain("teamup");
    expect(Math.max(...lines.map((line) => line.text.length))).toBeLessThanOrEqual(44);
    expect(lines.length).toBeLessThanOrEqual(DETAIL_MAX);
  });

  test("a long title and a long activity are wrapped at words, and stop after the third line", () => {
    const ref = row("teamup:paper-review")!;
    if (ref.section === "needs") throw new Error("not a tree row");
    const long = { ...ref, node: { ...ref.node, task: { ...ref.node.task, title: "find why the residuals of the northern stations drift with depth", activity: "experiment · the velocity model is too slow below twenty kilometres" } } };
    const lines = detailLines(long, 40);
    expect(lines.map((line) => line.text)).toEqual([" find why the residuals of the northern", " stations drift with depth", " teamup · paper-review · 1/4 · started"].slice(0, lines.length));
    expect(lines).toHaveLength(DETAIL_MAX);
    expect(lines.map((line) => line.text).join("\n")).not.toContain("…");
  });

  test("2026-12-25: a time of another day has its day, today's has none", () => {
    const text = (now: number) => detailLines(row("teamup:paper-review"), 120, 0, now).map((line) => line.text).join(" ");
    expect(text(NOW)).toMatch(/started \d\d:\d\d/u);
    expect(text(NOW + 2 * 86_400_000)).toMatch(/started [A-Z][a-z]{2} \d{1,2} \d\d:\d\d/u);
  });

  test("a row under Needs you: who asks, then the question whole", () => {
    const ask = ROWS.find((ref) => ref.section === "needs")!;
    const lines = detailLines(ask, 60);
    expect(lines[0]?.dim).toBe(false);
    expect(lines.slice(1).map((line) => line.text.trim()).join(" ")).toContain(ask.section === "needs" && ask.ask ? ask.ask.prompt.split(" ")[0]! : "");
  });

  test("no row, or a column too narrow for a sentence: no detail", () => {
    expect(detailLines(undefined, 80)).toEqual([]);
    expect(detailLines(row("teamup:paper-review"), 20)).toEqual([]);
  });

  test("a short region keeps every row for the list", () => {
    expect(detailRoom(DETAIL_MIN_HEIGHT - 1)).toBe(0);
    expect(detailRoom(DETAIL_MIN_HEIGHT)).toBe(DETAIL_MAX);
    expect(detailRows({ detail: [{ text: "a", dim: false }] }, 20)).toBe(2);
    expect(detailRows({ detail: [] }, 20)).toBe(0);
    expect(detailRows({ detail: [{ text: "a", dim: false }, { text: "b", dim: true }] }, 5)).toBe(0);
  });
});

describe("the detail in the region", () => {
  const input = { state: STATE, sid: "s1", width: 80, height: 20, now: NOW };

  test("the last rows of the Tasks page are the focused row's detail, under a blank row", () => {
    const frame = sideFrame(openSide(initialSide()), input);
    const texts = frame.panel.map(rowText);
    const detail = detailLines(frame.rows[0], 80);
    expect(detail.length).toBeGreaterThan(0);
    expect(texts.slice(-detail.length)).toEqual(detail.map((line) => line.text));
    expect(texts.at(-detail.length - 1)).toBe("");
  });

  test("it follows the cursor, and a list without the keys has none", () => {
    const side = openSide(initialSide());
    const moved = sideKey(side, "down", { state: STATE, sid: "s1", rows: sideFrame(side, input).rows, page: 5 }).side;
    const frame = sideFrame(moved, input);
    expect(frame.panel.map(rowText).at(-1)).toBe(detailLines(frame.rows[1], 80, 0, NOW).at(-1)!.text);
    const wide = { ...input, width: 140 };
    const blurred = { ...side, focused: false };
    const last = sideFrame(blurred, wide).panel.map(rowText).at(-1);
    expect(last).toBe("│");
  });

  test("a region under the minimum height has no detail", () => {
    const frame = sideFrame(openSide(initialSide()), { ...input, height: 10 });
    expect(frame.panel).toHaveLength(10);
    expect(frame.panel.map(rowText).join("\n")).not.toContain(detailLines(frame.rows[0], 80)[0]!.text + "\n");
  });

  test("the cursor's row is never under the detail: the window scrolls for it", () => {
    let side = openSide(initialSide());
    const small = { ...input, height: DETAIL_MIN_HEIGHT };
    for (let n = 0; n < ROWS.length - 1; n += 1) {
      const frame = sideFrame(side, small);
      side = { ...sideKey({ ...side, start: frame.start }, "down", { state: STATE, sid: "s1", rows: frame.rows, page: 5 }).side, start: frame.start };
    }
    const frame = sideFrame(side, small);
    const texts = frame.panel.map(rowText);
    const taken = detailRows({ detail: detailLines(frame.rows.at(-1), 80) }, small.height);
    expect(taken).toBeGreaterThan(0);
    expect(texts.slice(0, small.height - taken).some((text) => text.startsWith(" ▌"))).toBe(true);
  });
});
