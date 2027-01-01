/** Lane UX-S4, task s4-04: the Tasks region as rows (page, drawer, dock). */

import { describe, expect, test } from "bun:test";

import { displayWidth } from "../../../r4-console-core/src/lib/markdown-wrap";
import { type Row, rowText, spansText } from "../../../r4-console-core/src/render/index";
import { type TaskSections, sectionLines } from "../../../r4-console-core/src/tasks/index";
import { filterRow, headRows, panelLines, panelRows } from "../../src/shell2/tasks/panel";
import type { PanelInput } from "../../src/shell2/tasks/types";
import { Log, MIN, NOW, fold, scenario, sectionsOf } from "./fixtures";

const SECTIONS = sectionsOf(scenario());

function input(extra: Partial<PanelInput> = {}): PanelInput {
  return { sections: SECTIONS, cursor: -1, filter: "", mode: "page", width: 80, height: 20, start: 0, now: NOW, ...extra };
}

function texts(rows: readonly Row[]): string[] {
  return rows.map(rowText);
}

/** 60 running Tasks: a long list. */
function many(): TaskSections {
  const log = new Log("s1");
  for (let n = 0; n < 60; n += 1) {
    log.task({ id: `agent:a${n}`, kind: "agent", title: `agent ${String(n).padStart(2, "0")}`, state: "running", startedAt: NOW - MIN });
  }
  return sectionsOf(fold(log));
}

describe("panelLines", () => {
  test("a page prints the core's lines at the page width", () => {
    for (const width of [40, 80, 119]) {
      const lines = panelLines(input({ width }));
      expect(lines.map((line) => line.text)).toEqual(sectionLines(SECTIONS, width, { now: NOW }));
    }
  });

  test("a drawer and a dock give one column to the border", () => {
    expect(panelLines(input({ mode: "drawer", width: 40 })).map((line) => line.text)).toEqual(sectionLines(SECTIONS, 39, { now: NOW }));
    expect(panelLines(input({ mode: "dock", width: 44 })).map((line) => line.text)).toEqual(sectionLines(SECTIONS, 43, { now: NOW }));
  });

  test("every line says what it is and which row it draws", () => {
    const lines = panelLines(input());
    expect(lines.map((line) => line.kind)).toEqual([
      "title", "needs", "title", "running", "running", "running", "running", "running", "running", "title", "done", "done",
    ]);
    expect(lines.map((line) => line.row)).toEqual([-1, 0, -1, 1, 2, 3, 4, 5, 6, -1, 7, 8]);
    expect(lines[0]!.text).toBe(" NEEDS YOU (1)");
    expect(lines[2]!.text).toBe(" RUNNING (3)");
    expect(lines[9]!.text).toBe(" DONE (2)");
  });

  test("the cursor row has the focus bar, and only that row", () => {
    const lines = panelLines(input({ cursor: 2 }));
    expect(lines.map((line) => line.text)).toEqual(sectionLines(SECTIONS, 80, { now: NOW, cursor: 2 }));
    expect(lines.filter((line) => line.text.includes("▌")).map((line) => line.row)).toEqual([2]);
    expect(panelLines(input()).some((line) => line.text.includes("▌"))).toBe(false);
  });

  test("the glyph options reach the rows", () => {
    const options = { ascii: true, spinnerFrame: 3 };
    expect(panelLines(input(options)).map((line) => line.text)).toEqual(sectionLines(SECTIONS, 80, { now: NOW, ...options }));
    const moved = { spinnerFrame: 3 };
    expect(panelLines(input(moved)).map((line) => line.text)).toEqual(sectionLines(SECTIONS, 80, { now: NOW, ...moved }));
    const still = { reducedMotion: true };
    expect(panelLines(input(still)).map((line) => line.text)).toEqual(sectionLines(SECTIONS, 80, { now: NOW, ...still }));
  });

  test("the clock and the zone reach the rows", () => {
    const later = panelLines(input({ now: NOW + 5 * MIN, utcOffsetMin: 540 })).map((line) => line.text);
    expect(later).toEqual(sectionLines(SECTIONS, 80, { now: NOW + 5 * MIN, utcOffsetMin: 540 }));
    expect(later).not.toEqual(panelLines(input()).map((line) => line.text));
  });

  test("an empty list is one line that says so", () => {
    const none = sectionsOf(fold(new Log("s1")));
    expect(panelLines(input({ sections: none }))).toEqual([{ text: " · no tasks", kind: "empty", row: -1 }]);
    const unmatched = sectionsOf(scenario(), "zzz");
    expect(panelLines(input({ sections: unmatched, filter: " zzz " }))).toEqual([{ text: ' · no task matches "zzz"', kind: "empty", row: -1 }]);
    expect(panelLines(input({ sections: unmatched, filter: "zzz", width: 12 }))[0]!.text).toBe(' · no task…');
  });

  test("no line is wider than the list", () => {
    for (const width of [24, 40, 60, 80, 120]) {
      for (const line of panelLines(input({ width, cursor: 1 }))) expect(displayWidth(line.text)).toBeLessThanOrEqual(width);
    }
  });
});

describe("panelRows, a page", () => {
  test("exactly the height: the lines, then blank rows", () => {
    const rows = panelRows(input({ height: 20 }));
    expect(rows).toHaveLength(20);
    expect(texts(rows).slice(0, 12)).toEqual(sectionLines(SECTIONS, 80, { now: NOW }));
    expect(rows.slice(12).every((row) => row.spans.length === 0)).toBe(true);
    expect(rows.every((row) => row.region === "thread")).toBe(true);
  });

  test("a line is one span in the style of its kind", () => {
    const rows = panelRows(input({ height: 12 }));
    expect(rows.map((row) => row.spans.length)).toEqual(Array.from({ length: 12 }, () => 1));
    expect(rows.map((row) => row.spans[0]!.style)).toEqual([
      "bold", "needsYou", "bold", undefined, undefined, undefined, undefined, undefined, undefined, "bold", "dim", "dim",
    ]);
  });

  test("a filter that asks for workflows says where they are listed (UX review 2026-12-30, persona-08)", () => {
    // No task of the list matches (the fixture's workflow run is left out).
    const unmatched = sectionsOf(scenario(), "zzz");
    expect(panelLines(input({ sections: unmatched, filter: "workflow" })).map((line) => line.text)).toEqual([
      ' · no task matches "workflow"',
      " · /workflows lists the workflows",
    ]);
    // A drawer cuts neither line's start; any other filter has one line.
    const drawer = panelLines(input({ sections: unmatched, filter: "wor", mode: "drawer", width: 38 }));
    expect(drawer.map((line) => line.text)).toEqual([' · no task matches "wor"', " · /workflows lists the workflows"]);
    expect(panelLines(input({ sections: unmatched, filter: "wo" }))).toHaveLength(1);
    expect(panelLines(input({ sections: unmatched, filter: "works" }))).toHaveLength(1);
  });

  test("the empty line is dim", () => {
    const rows = panelRows(input({ sections: sectionsOf(fold(new Log("s1"))), height: 3 }));
    expect(rows[0]!.spans).toEqual([{ text: " · no tasks", style: "dim" }]);
    expect(rows[1]!.spans).toEqual([]);
  });

  test("the window starts at `start`", () => {
    const all = sectionLines(SECTIONS, 80, { now: NOW });
    expect(texts(panelRows(input({ height: 4, start: 3 })))).toEqual(all.slice(3, 7));
    expect(texts(panelRows(input({ height: 4, start: 10 })))).toEqual([all[10]!, all[11]!, "", ""]);
    expect(texts(panelRows(input({ height: 2, start: -5 })))).toEqual(all.slice(0, 2));
    expect(texts(panelRows(input({ height: 2, start: 40 })))).toEqual(["", ""]);
  });

  test("a long list is windowed, nothing is capped", () => {
    const sections = many();
    const all = sectionLines(sections, 80, { now: NOW, cursor: 59 });
    expect(all).toHaveLength(61);
    const rows = panelRows(input({ sections, cursor: 59, height: 20, start: 41 }));
    expect(texts(rows)).toEqual(all.slice(41, 61));
    expect(rowText(rows[19]!)).toContain("▌");
    expect(rowText(rows[19]!)).toContain("agent 59");
  });

  test("no height, no rows", () => {
    expect(panelRows(input({ height: 0 }))).toEqual([]);
    expect(panelRows(input({ height: -3 }))).toEqual([]);
  });
});

describe("panelRows, a drawer and a dock", () => {
  test("every row starts with the border", () => {
    const rows = panelRows(input({ mode: "drawer", width: 40, height: 16 }));
    expect(rows).toHaveLength(16);
    expect(rows.every((row) => row.spans[0]!.text === "│" && row.spans[0]!.style === "border")).toBe(true);
    expect(rows.every((row) => row.region === "thread")).toBe(true);
  });

  // UX review 2026-12-30 (rubric-27): the filter has a row of its own, as
  // on every page; the title carried `type to filter` at its right.
  test("the head names the region; the row under it is the filter row of every list", () => {
    const [head, filter] = panelRows(input({ mode: "drawer", width: 40, height: 16 })) as [Row, Row];
    expect(spansText(head.spans)).toBe("│ Tasks");
    expect(head.spans[1]).toEqual({ text: " Tasks", style: "bold" });
    expect(spansText(filter.spans)).toBe("│ › type to filter");
    expect(filter.spans.slice(1)).toEqual(filterRow("", 39).spans);
    expect(filter.spans.at(-1)).toEqual({ text: "type to filter", style: "dim" });
  });

  test("the filter row shows the filter once there is one", () => {
    const [head, filter] = panelRows(input({ mode: "dock", width: 44, height: 16, filter: "fit" })) as [Row, Row];
    expect(spansText(head.spans)).toBe("│ Tasks");
    expect(spansText(filter.spans)).toBe("│ › fit");
    expect(headRows({ mode: "dock" })).toBe(2);
    expect(headRows({ mode: "page" })).toBe(0);
  });

  test("the lines follow the head, then the border alone", () => {
    const rows = panelRows(input({ mode: "drawer", width: 40, height: 16, cursor: 2 }));
    const all = sectionLines(SECTIONS, 39, { now: NOW, cursor: 2 });
    expect(texts(rows).slice(2, 14)).toEqual(all.map((line) => `│${line}`));
    expect(rows.slice(14).map((row) => row.spans)).toEqual([[{ text: "│", style: "border" }], [{ text: "│", style: "border" }]]);
    expect(rows[3]!.spans[1]!.style).toBe("needsYou");
    expect(rows[2]!.spans[1]!.style).toBe("bold");
  });

  test("the window: the head stays, the list moves", () => {
    const all = sectionLines(SECTIONS, 43, { now: NOW });
    const rows = panelRows(input({ mode: "dock", width: 44, height: 5, start: 6 }));
    expect(rowText(rows[0]!)).toContain("Tasks");
    expect(texts(rows)[1]).toBe("│ › type to filter");
    expect(texts(rows).slice(2)).toEqual(all.slice(6, 9).map((line) => `│${line}`));
  });

  test("a region one row high is the head", () => {
    const rows = panelRows(input({ mode: "drawer", width: 40, height: 1 }));
    expect(rows).toHaveLength(1);
    expect(rowText(rows[0]!)).toContain("Tasks");
  });

  test("the ASCII set draws the border with a bar", () => {
    const rows = panelRows(input({ mode: "drawer", width: 40, height: 4, ascii: true }));
    expect(rows.every((row) => row.spans[0]!.text === "|")).toBe(true);
  });

  test("no row is wider than the region", () => {
    for (const [mode, width] of [["drawer", 40], ["dock", 44]] as const) {
      for (const row of panelRows(input({ mode, width, height: 16, cursor: 3, filter: "a filter that is far too long to fit in the head row" }))) {
        expect(displayWidth(spansText(row.spans))).toBeLessThanOrEqual(width);
      }
    }
  });
});

describe("filterRow", () => {
  test("empty: the hint, dim", () => {
    expect(filterRow("", 80)).toEqual({ region: "composer", spans: [{ text: " › " }, { text: "type to filter", style: "dim" }] });
  });

  test("with text: the filter", () => {
    expect(filterRow("fit", 80)).toEqual({ region: "composer", spans: [{ text: " › " }, { text: "fit" }] });
  });

  test("cut to the width", () => {
    const row = filterRow("x".repeat(100), 20);
    expect(displayWidth(spansText(row.spans))).toBeLessThanOrEqual(20);
    // Lane ux (2026-12-04): the end of the typing stays on screen (`fitTail`).
    expect(spansText(row.spans)).toBe(` › …${"x".repeat(16)}`);
    expect(spansText(filterRow(`${"x".repeat(100)}end`, 20).spans).endsWith("xend")).toBe(true);
  });
});
