/**
 * The dock cap (lane UX-S3, task s3-06): the Thread keeps at least 12 rows
 * at 80x24, and a frame keeps its height when the dock changes.
 */

import { describe, expect, it } from "bun:test";
import type { Row } from "../../../r4-console-core/src/render/index";
import { THREAD_MIN_ROWS, dockCap, fitThread, placeDock } from "../../src/shell2/dock/cap";
import { frozen } from "./helpers";

function rows(region: Row["region"], count: number, tag: string = region): Row[] {
  return Array.from({ length: count }, (_unused, index): Row => ({ region, spans: [{ text: `${tag} ${index + 1}` }] }));
}

const first = (list: readonly Row[]): string | undefined => list[0]?.spans[0]?.text;
const last = (list: readonly Row[]): string | undefined => list[list.length - 1]?.spans[0]?.text;

describe("dockCap", () => {
  it("the examples of the seam", () => {
    expect(dockCap(24, 4)).toBe(8);
    expect(dockCap(24, 3)).toBe(9);
    expect(dockCap(40, 4)).toBe(16);
    expect(dockCap(10, 4)).toBe(3);
    expect(dockCap(5, 4)).toBe(1);
    expect(dockCap(4, 4)).toBe(0);
    expect(dockCap(3, 4)).toBe(0);
  });

  it("at 80x24 the Thread keeps 12 rows, with and without the live line", () => {
    for (const fixed of [3, 4]) {
      expect(24 - fixed - dockCap(24, fixed)).toBeGreaterThanOrEqual(12);
    }
    expect(24 - 4 - dockCap(24, 4)).toBe(12);
  });

  it("the Thread keeps half of every screen tall enough for the smallest card", () => {
    for (let height = 14; height <= 60; height += 1) {
      for (const fixed of [3, 4, 11]) {
        const cap = dockCap(height, fixed);
        const left = Math.max(0, height - fixed);
        expect(cap).toBeGreaterThanOrEqual(0);
        expect(cap).toBeLessThanOrEqual(left);
        if (left - Math.floor(height / 2) >= 3) expect(height - fixed - cap).toBe(Math.floor(height / 2));
      }
    }
  });

  it("a short screen still has room for the smallest card when rows are left", () => {
    expect(dockCap(8, 4)).toBe(3);
    expect(dockCap(7, 4)).toBe(3);
    expect(dockCap(6, 4)).toBe(2);
    expect(dockCap(12, 3)).toBe(3);
  });

  // UX review 2026-12-30 (rubric-03): the rows a card needs to show what
  // it asks about come from the Thread, which keeps 3.
  it("a card that needs more than the half takes it, down to 3 rows of Thread", () => {
    expect(dockCap(24, 4, 13)).toBe(13);
    expect(dockCap(24, 4, 40)).toBe(17);
    expect(24 - 4 - dockCap(24, 4, 40)).toBe(THREAD_MIN_ROWS);
    expect(dockCap(40, 4, 25)).toBe(25);
    expect(dockCap(40, 4, 99)).toBe(33);
  });

  it("a card that needs less than the half changes nothing", () => {
    expect(dockCap(24, 4, 5)).toBe(dockCap(24, 4));
    expect(dockCap(24, 4, 8)).toBe(8);
    expect(dockCap(40, 4, 0)).toBe(16);
  });

  it("a need never takes more than the screen has, or less than before", () => {
    for (let height = 3; height <= 60; height += 1) {
      for (const fixed of [3, 4, 11]) {
        for (const need of [0, 3, 9, 20, 200]) {
          const cap = dockCap(height, fixed, need);
          expect(cap).toBeGreaterThanOrEqual(dockCap(height, fixed));
          expect(cap).toBeLessThanOrEqual(Math.max(0, height - fixed));
          if (cap > dockCap(height, fixed)) expect(height - fixed - cap).toBeGreaterThanOrEqual(THREAD_MIN_ROWS);
        }
      }
    }
    expect(dockCap(10, 4, 40)).toBe(3);
  });

  it("an odd height: the Thread keeps the half rounded down", () => {
    expect(dockCap(25, 4)).toBe(9);
    expect(dockCap(41, 3)).toBe(18);
  });
});

describe("fitThread", () => {
  it("a longer Thread: its last rows", () => {
    const fitted = fitThread(rows("thread", 30), 12);
    expect(fitted).toHaveLength(12);
    expect(first(fitted)).toBe("thread 19");
    expect(last(fitted)).toBe("thread 30");
  });

  it("a shorter Thread: blank Thread rows after it", () => {
    const whole = rows("thread", 2);
    const fitted = fitThread(whole, 5);
    expect(fitted).toHaveLength(5);
    expect(fitted.slice(0, 2)).toEqual(whole);
    expect(fitted.slice(2)).toEqual([
      { region: "thread", spans: [] },
      { region: "thread", spans: [] },
      { region: "thread", spans: [] },
    ]);
    expect(fitted[2]).not.toBe(fitted[3]);
  });

  it("the exact size: the same rows in a new array", () => {
    const whole = rows("thread", 4);
    const fitted = fitThread(whole, 4);
    expect(fitted).toEqual(whole);
    expect(fitted).not.toBe(whole);
  });

  it("a valid focus id stays inside the dock-aware crop", () => {
    const whole = rows("thread", 5);
    whole[2] = { ...whole[2], id: "focus-tool" } as Row;
    const fitted = fitThread(whole, 2, "focus-tool");
    expect(fitted).toEqual([whole[2], whole[3]]);
  });

  it("no room: no row", () => {
    expect(fitThread(rows("thread", 4), 0)).toEqual([]);
    expect(fitThread(rows("thread", 4), -2)).toEqual([]);
    expect(fitThread([], 0)).toEqual([]);
  });

  it("an empty Thread: blank rows only", () => {
    expect(fitThread([], 2)).toEqual([
      { region: "thread", spans: [] },
      { region: "thread", spans: [] },
    ]);
  });

  it("does not change its argument", () => {
    expect(() => fitThread(frozen(rows("thread", 3)), 2)).not.toThrow();
    expect(() => fitThread(frozen(rows("thread", 3)), 6)).not.toThrow();
  });
});

describe("placeDock", () => {
  const whole = rows("thread", 40);

  it("a taller dock takes rows from the Thread; the frame keeps its height", () => {
    const current = { thread: whole.slice(-17), dock: rows("dock", 3, "old") };
    const placed = placeDock(current, whole, rows("dock", 8, "new"));
    expect(placed.dock).toEqual(rows("dock", 8, "new"));
    expect(placed.thread).toHaveLength(12);
    expect(first(placed.thread)).toBe("thread 29");
    expect(last(placed.thread)).toBe("thread 40");
  });

  it("a smaller dock gives rows back to the Thread", () => {
    const current = { thread: whole.slice(-12), dock: rows("dock", 8, "old") };
    const placed = placeDock(current, whole, []);
    expect(placed.dock).toEqual([]);
    expect(placed.thread).toHaveLength(20);
    expect(first(placed.thread)).toBe("thread 21");
  });

  it("a short Thread is padded below, above the dock", () => {
    const short = rows("thread", 2);
    const current = { thread: fitThread(short, 20), dock: [] };
    const placed = placeDock(current, short, rows("dock", 7));
    expect(placed.thread).toHaveLength(13);
    expect(placed.thread.slice(0, 2)).toEqual(short);
    expect(placed.thread[12]).toEqual({ region: "thread", spans: [] });
    expect(placed.dock).toHaveLength(7);
  });

  it("a dock taller than the frame keeps its last rows; the Thread has none", () => {
    const current = { thread: whole.slice(-2), dock: rows("dock", 1, "old") };
    const placed = placeDock(current, whole, rows("dock", 5, "new"));
    expect(placed.thread).toEqual([]);
    expect(placed.dock).toHaveLength(3);
    expect(first(placed.dock)).toBe("new 3");
    expect(last(placed.dock)).toBe("new 5");
  });

  it("an empty frame stays empty", () => {
    expect(placeDock({ thread: [], dock: [] }, whole, rows("dock", 2))).toEqual({ thread: [], dock: [] });
  });

  it("the height is the same for every dock", () => {
    const current = { thread: whole.slice(-15), dock: rows("dock", 5, "old") };
    for (let size = 0; size <= 25; size += 1) {
      const placed = placeDock(current, whole, rows("dock", size, "new"));
      expect(placed.thread.length + placed.dock.length).toBe(20);
    }
  });

  it("new arrays; no argument is changed", () => {
    const current = frozen({ thread: whole.slice(-10), dock: rows("dock", 2, "old") });
    const dock = frozen(rows("dock", 4, "new"));
    const placed = placeDock(current, frozen(whole), dock);
    expect(placed.dock).toEqual(dock);
    expect(placed.dock).not.toBe(dock);
    expect(placed.thread).not.toBe(current.thread);
  });
});
