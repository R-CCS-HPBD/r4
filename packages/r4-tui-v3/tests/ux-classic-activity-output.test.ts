/**
 * Classic console, the Activity log's Output tab and the words that point
 * to it (UX review 2026-12-30, tui-classic-rubric-19; review of its fix).
 *
 * Seen on the first fix at 120x40: "[20:09:39] Job details for fx-job-1"
 * with the rest (" failed: …") cut off at the pane's edge and no mark, so
 * a failed load read like a loaded one; error cards said "open /logs" for
 * the pane titled "Activity log"; the Sessions key hints had no `t`.
 */
import { describe, expect, test } from "bun:test";
import { OUTPUT_ROWS_PER_LINE, earlierLinesRow, outputLineRows, outputRows } from "../src/lib/activity-output";
import { verbLine } from "../src/components/error-card-view";
import { sessionFooterHints } from "../src/routes/sessions";

const FAILED = "[20:09:39] Job details for fx-job-1 failed: pty fixture: 'r4 job describe fx-job-1' is not scripted";

describe("Output tab rows", () => {
  test("a long line is wrapped, not cut: its outcome can be read at 38 columns", () => {
    const rows = outputLineRows(FAILED, 38);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((row) => row.length <= 38)).toBe(true);
    expect(rows.join(" ")).toBe(FAILED);
    expect(rows.join(" ")).toContain("failed:");
  });

  test("a line too long for its rows ends in an ellipsis", () => {
    const rows = outputLineRows(`${FAILED} ${"detail ".repeat(40)}`, 38);
    expect(rows).toHaveLength(OUTPUT_ROWS_PER_LINE);
    expect(rows[OUTPUT_ROWS_PER_LINE - 1]!.endsWith("…")).toBe(true);
    expect(rows.every((row) => row.length <= 38)).toBe(true);
  });

  test("whole lines only, newest first; the newest is always shown", () => {
    const lines = [FAILED, "[20:09:30] Stop endpoint fx-ep-1: accepted", "[20:09:20] older line"];
    const rows = outputRows(lines, 40, 4);
    expect(rows[0]).toBe("[20:09:39] Job details for fx-job-1");
    expect(rows[1]!.startsWith("  failed:")).toBe(true);
    expect(rows.length).toBeLessThanOrEqual(4);
    expect(rows.join("\n")).not.toContain("older line");
    expect(outputRows([FAILED], 40, 1).length).toBeGreaterThan(1);
    expect(outputRows(["short"], 40, 6)).toEqual(["short"]);
  });

  // Review round 2: after two failed stops and two other lines only the
  // newest two were shown, with no sign that older lines exist.
  test("lines that do not fit are counted in the last row, inside the tray's rows", () => {
    const lines = [FAILED, FAILED.replace("39", "30"), "[20:09:20] older line", "[20:09:10] oldest line"];
    const rows = outputRows(lines, 40, 6);
    expect(rows.length).toBeLessThanOrEqual(6);
    // The newest line takes three rows; the next would not leave the note a row.
    expect(rows[rows.length - 1]).toBe(earlierLinesRow(3));
    expect(earlierLinesRow(2)).toBe("… 2 earlier lines not shown");
    expect(earlierLinesRow(1)).toBe("… 1 earlier line not shown");
    // Everything shown: no such row.
    expect(outputRows(["a", "b", "c"], 40, 6)).toEqual(["a", "b", "c"]);
    expect(outputRows(["a", "b", "c"], 40, 3)).toEqual(["a", "b", "c"]);
    expect(outputRows(["a", "b", "c", "d"], 40, 3)).toEqual(["a", "b", earlierLinesRow(2)]);
  });
});

describe("one name for the tray, and every keyed verb in the hints", () => {
  test("error cards say 'Activity log', not '/logs'", () => {
    expect(verbLine({ retryable: false } as never)).toBe("↵ open the Activity log");
    expect(verbLine({ retryable: true } as never)).toBe("↵ retry · l open the Activity log");
  });

  test("the Sessions key hints name t for a Server session only", () => {
    const base = { id: "fxsess01", name: "s", model: "m", venue: "local" };
    expect(sessionFooterHints(base as never)).not.toContain("t stop remote");
    const hints = sessionFooterHints({ ...base, venue: "frontend" } as never);
    expect(hints).toContain("t stop remote");
    expect(hints).toContain("d archive");
  });
});
