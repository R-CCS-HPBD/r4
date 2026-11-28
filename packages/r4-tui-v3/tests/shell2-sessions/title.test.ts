/** The terminal title as attention state (task s5-06, plan section 2.6). */

import { describe, expect, it } from "bun:test";
import { createTitleWriter, titleSequence, titleText } from "../../src/shell2/sessions/title";
import { TITLE_IDLE, TITLE_MAX, TITLE_NEEDS_YOU, TITLE_WORKING } from "../../src/shell2/sessions/types";

describe("titleText", () => {
  it("an open Ask wins over running work", () => {
    expect(titleText({ running: 0, needsYou: 1 })).toBe("r4 ? needs you");
    expect(titleText({ running: 3, needsYou: 2 })).toBe(TITLE_NEEDS_YOU);
  });

  it("running work, then idle", () => {
    expect(titleText({ running: 1, needsYou: 0 })).toBe(TITLE_WORKING);
    expect(titleText({ running: 0, needsYou: 0 })).toBe(TITLE_IDLE);
    expect(titleText({ running: -1, needsYou: -1 })).toBe(TITLE_IDLE);
  });
});

describe("titleSequence", () => {
  it("is OSC 0 ended by BEL", () => {
    expect(titleSequence("r4 ? needs you")).toBe("\x1b]0;r4 ? needs you\x07");
    expect(titleSequence("")).toBe("\x1b]0;\x07");
  });

  it("removes every control character from the text", () => {
    expect(titleSequence("a\x07b\x1b]0;c\nd\te\x7ff\x9cg\x00")).toBe("\x1b]0;ab]0;cdefg\x07");
  });

  it("keeps text that is not control", () => {
    expect(titleSequence("r4 · working 残差 🙂")).toBe("\x1b]0;r4 · working 残差 🙂\x07");
  });

  it("cuts a long title by code points", () => {
    expect(titleSequence("x".repeat(TITLE_MAX + 20))).toBe(`\x1b]0;${"x".repeat(TITLE_MAX)}\x07`);
    expect(titleSequence("🙂".repeat(TITLE_MAX + 1))).toBe(`\x1b]0;${"🙂".repeat(TITLE_MAX)}\x07`);
    expect(titleSequence(`${"\x07".repeat(50)}${"y".repeat(TITLE_MAX)}`)).toBe(`\x1b]0;${"y".repeat(TITLE_MAX)}\x07`);
  });
});

describe("createTitleWriter", () => {
  function recorder() {
    const out: string[] = [];
    return { out, write: (data: string): void => void out.push(data) };
  }

  it("writes a title once, and again only when it changes", () => {
    const { out, write } = recorder();
    const title = createTitleWriter(write);
    expect(title.set(TITLE_IDLE)).toBe(true);
    expect(title.set(TITLE_IDLE)).toBe(false);
    expect(title.set(TITLE_NEEDS_YOU)).toBe(true);
    expect(title.set(TITLE_NEEDS_YOU)).toBe(false);
    expect(title.set(TITLE_IDLE)).toBe(true);
    expect(out).toEqual([titleSequence(TITLE_IDLE), titleSequence(TITLE_NEEDS_YOU), titleSequence(TITLE_IDLE)]);
  });

  it("writes nothing before the first set", () => {
    const { out, write } = recorder();
    createTitleWriter(write);
    expect(out).toEqual([]);
  });

  it("a write that throws is swallowed and tried again", () => {
    const out: string[] = [];
    let broken = true;
    const title = createTitleWriter((data) => {
      if (broken) throw new Error("EPIPE");
      out.push(data);
    });
    expect(title.set(TITLE_WORKING)).toBe(false);
    broken = false;
    expect(title.set(TITLE_WORKING)).toBe(true);
    expect(title.set(TITLE_WORKING)).toBe(false);
    expect(out).toEqual([titleSequence(TITLE_WORKING)]);
  });

  it("reset gives the title back once", () => {
    const { out, write } = recorder();
    const title = createTitleWriter(write);
    title.reset();
    expect(out).toEqual([]);
    title.set(TITLE_NEEDS_YOU);
    title.reset();
    title.reset();
    expect(out).toEqual([titleSequence(TITLE_NEEDS_YOU), titleSequence("")]);
  });

  it("after a reset the same title is written again", () => {
    const { out, write } = recorder();
    const title = createTitleWriter(write);
    title.set(TITLE_IDLE);
    title.reset();
    expect(title.set(TITLE_IDLE)).toBe(true);
    expect(out).toHaveLength(3);
  });

  it("a reset whose write throws does not throw", () => {
    let calls = 0;
    const title = createTitleWriter(() => {
      calls += 1;
      if (calls > 1) throw new Error("closed");
    });
    title.set(TITLE_IDLE);
    expect(() => title.reset()).not.toThrow();
    expect(calls).toBe(2);
    title.reset();
    expect(calls).toBe(2);
  });

  it("two writers do not share state", () => {
    const a = recorder();
    const b = recorder();
    createTitleWriter(a.write).set(TITLE_IDLE);
    expect(createTitleWriter(b.write).set(TITLE_IDLE)).toBe(true);
    expect(b.out).toHaveLength(1);
  });
});
