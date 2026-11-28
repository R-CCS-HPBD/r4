/** The helpers every Sessions module shares (implemented with the seam). */

import { describe, expect, it } from "bun:test";
import { clip, entryDetail, entryStateKey, isRemoteRunning, oneLine } from "../../src/shell2/sessions/entry";

describe("entry helpers", () => {
  it("entryStateKey maps the server's word to a glyph key", () => {
    expect(["completed", "error", "stopped", "ongoing", "", "paused", "__proto__"].map((state) => entryStateKey({ state }))).toEqual([
      "done",
      "failed",
      "stopped",
      "waiting",
      "waiting",
      "waiting",
      "waiting",
    ]);
  });

  it("entryDetail says the state word, then the turns", () => {
    expect(entryDetail({ state: "completed", turns: 5 })).toBe("5 turns");
    expect(entryDetail({ state: "completed", turns: 1 })).toBe("1 turn");
    expect(entryDetail({ state: "error", turns: 2 })).toBe("failed · 2 turns");
    expect(entryDetail({ state: "stopped", turns: 0 })).toBe("stopped");
    expect(entryDetail({ state: "ongoing", turns: 0 })).toBe("");
  });

  it("isRemoteRunning: ongoing on a venue that is not this machine", () => {
    expect(isRemoteRunning({ state: "ongoing", venue: "frontend" })).toBe(true);
    expect(isRemoteRunning({ state: "ongoing", venue: "cluster:alpha" })).toBe(true);
    expect(isRemoteRunning({ state: "ongoing", venue: "local" })).toBe(false);
    expect(isRemoteRunning({ state: "ongoing", venue: "" })).toBe(false);
    expect(isRemoteRunning({ state: "completed", venue: "frontend" })).toBe(false);
  });

  it("oneLine is one display-safe line", () => {
    expect(oneLine("  a\n\n b\t c ")).toBe("a b c");
    expect(oneLine("x\x1b[31mred\x1b[0m\x07")).not.toMatch(/[\x00-\x1f\x7f-\x9f]/u);
    expect(oneLine("")).toBe("");
  });

  it("clip cuts by code points", () => {
    expect(clip("abcdef", 3)).toBe("abc");
    expect(clip("🙂🙂🙂", 2)).toBe("🙂🙂");
    expect(clip("ab", 5)).toBe("ab");
    expect(clip("ab", -1)).toBe("");
  });
});
