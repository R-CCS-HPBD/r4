/** Lane UX-S4: the key of a row (implemented at the design commit). */

import { describe, expect, test } from "bun:test";

import { rowKey } from "../../src/shell2/tasks/row-key";
import { TEAM, rowsOf, scenario } from "./fixtures";

const TEAM_KEY = `task:s1:${TEAM}`;

describe("rowKey", () => {
  test("an Ask row and a Task row have keys of their own", () => {
    const rows = rowsOf(scenario());
    expect(rowKey(rows[0]!)).toBe("ask:s1:a1");
    expect(rowKey(rows[1]!)).toBe(TEAM_KEY);
    expect(rowKey(rows[6]!)).toBe("task:s2:workflow:video-ai");
    expect(new Set(rows.map(rowKey)).size).toBe(rows.length);
  });
});
