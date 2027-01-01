import { describe, expect, test } from "bun:test";
import { TRANSCRIPT_RECENT_MESSAGES, transcriptStart } from "../src/lib/transcript-window";

describe("bounded transcript mounting", () => {
  test("keeps recent messages mounted and retains original cursor offsets", () => {
    const count = TRANSCRIPT_RECENT_MESSAGES * 2;
    expect(transcriptStart(count, null, false)).toBe(TRANSCRIPT_RECENT_MESSAGES);
    expect(transcriptStart(10, null, false)).toBe(0);
  });

  test("expansion and an old cursor can include older history", () => {
    const count = TRANSCRIPT_RECENT_MESSAGES * 2;
    expect(transcriptStart(count, 3, false)).toBe(3);
    expect(transcriptStart(count, 3, true)).toBe(0);
  });
});
