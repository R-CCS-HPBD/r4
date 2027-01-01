/**
 * UX review 2026-12-30, decision D1 (tui-classic-rubric-01, -02): a key
 * that arrives right after a card appears, or that continues a typing
 * burst, is not an answer. On the base there was no guard at all: the
 * first letter of "also check the residuals" accepted a plan on autopilot
 * and the `a` of "actually wait" granted a tool for the session.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import {
  CARD_GUARD_MS,
  TYPING_GAP_MS,
  cardAppeared,
  cardGone,
  cardGuarded,
  noteTextKey,
  resetCardGuardForTests,
  settleCardGuardForTests,
  typingBurst,
} from "../src/lib/card-guard";

beforeEach(resetCardGuardForTests);

describe("card guard", () => {
  test("a key in the first 600 ms after the card appears is guarded", () => {
    cardAppeared("c", 1_000);
    expect(CARD_GUARD_MS).toBe(600);
    expect(cardGuarded("c", 1_000)).toBe(true);
    expect(cardGuarded("c", 1_599)).toBe(true);
    expect(cardGuarded("c", 1_600)).toBe(false);
  });

  test("a card nobody announced counts as just shown", () => {
    expect(cardGuarded("late", 5_000)).toBe(true);
    expect(cardGuarded("late", 5_000 + CARD_GUARD_MS)).toBe(false);
  });

  test("a typing burst that began before the card keeps its keys guarded", () => {
    noteTextKey(900); // typed in the composer
    cardAppeared("c", 1_000);
    // Keys keep arriving closer than the gap: all guarded, long after 600 ms.
    let now = 1_000;
    for (let i = 0; i < 10; i += 1) {
      now += TYPING_GAP_MS - 100;
      expect(cardGuarded("c", now)).toBe(true);
      noteTextKey(now);
    }
    // A pause ends the burst: the next key may answer.
    expect(cardGuarded("c", now + TYPING_GAP_MS)).toBe(false);
  });

  test("a burst that begins on the card (a non-answer letter first) guards what follows", () => {
    cardAppeared("c", 0);
    expect(cardGuarded("c", 5_000)).toBe(false);
    noteTextKey(5_000); // the card kept "c" of "actually" as text
    expect(typingBurst(5_100)).toBe(true);
    expect(cardGuarded("c", 5_100)).toBe(true); // the "y" of "actually"
  });

  test("re-announcing a card does not restart its guard; a new card has its own", () => {
    cardAppeared("c", 0);
    cardAppeared("c", 10_000);
    expect(cardGuarded("c", 10_001)).toBe(false);
    cardGone("c");
    cardAppeared("c", 20_000);
    expect(cardGuarded("c", 20_001)).toBe(true);
  });

  test("the test helper settles every card on screen", () => {
    cardAppeared("c", Date.now());
    noteTextKey(Date.now());
    settleCardGuardForTests();
    expect(cardGuarded("c", Date.now())).toBe(false);
  });
});
