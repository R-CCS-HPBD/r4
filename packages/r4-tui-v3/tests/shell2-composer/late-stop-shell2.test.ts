/**
 * UX review 2026-12-30, persona-07: a stop key that arrives just after the
 * turn ended does nothing. Esc Esc right after `✓ 5.6s` opened the rewind
 * card ("that prompt, its reply and everything after it leave the
 * session"), and Ctrl+C twice ended the program. Every case but the last
 * two fails on the composer of 2026-12-29.
 */

import { describe, expect, test } from "bun:test";
import { QUIT_HINT, createComposerHarness } from "../../src/shell2/composer";
import { LATE_STOP_HINT, LATE_STOP_MS, REWIND_LINE, STOPPED_KEPT_HINT, STOPPING_HINT } from "../../src/shell2/composer/model";

/** A turn that ran and ended by itself, `ago` ms before now. */
function afterTurn(ago: number) {
  const h = createComposerHarness({ state: { busy: true }, commands: [{ name: "rewind", help: "", needsArgs: false }] });
  h.finishTurn();
  h.advance(ago);
  return h;
}

const dispatched = (h: ReturnType<typeof afterTurn>): string[] => (h.slash as unknown as { dispatched: string[] }).dispatched;

describe("a stop key just after the turn ended (persona-07)", () => {
  test("Esc Esc opens no rewind: each press says the turn had ended", () => {
    const h = afterTurn(300);
    h.press("escape");
    h.advance(300);
    h.press("escape");
    expect(dispatched(h)).toEqual([]);
    expect(h.toasts).toEqual([LATE_STOP_HINT, LATE_STOP_HINT]);
  });

  test("the first Esc of a stop that the turn's end overtook arms nothing either", () => {
    const h = createComposerHarness({ state: { busy: true }, commands: [{ name: "rewind", help: "", needsArgs: false }] });
    h.press("escape");
    h.finishTurn();
    h.advance(200);
    h.press("escape");
    h.advance(200);
    h.press("escape");
    expect(h.log).not.toContain("stop");
    expect(dispatched(h)).toEqual([]);
  });

  test("Ctrl+C twice does not quit, and does not arm the quit", () => {
    const h = afterTurn(200);
    h.press("ctrl+c");
    h.advance(200);
    h.press("ctrl+c");
    expect(h.log).not.toContain("quit");
    expect(h.toasts).toEqual([LATE_STOP_HINT, LATE_STOP_HINT]);
    // The quit starts from nothing once the moment has passed.
    h.advance(LATE_STOP_MS);
    h.press("ctrl+c");
    expect(h.log).not.toContain("quit");
    expect(h.toasts.at(-1)).toBe(QUIT_HINT);
  });

  test("a late Esc still closes what is open beside the chat", () => {
    const h = createComposerHarness({ state: { busy: true }, events: { onEscape: () => true } });
    h.finishTurn();
    h.press("escape");
    expect(h.toasts).toEqual([]);
  });

  test("after the moment has passed Esc Esc is the rewind and Ctrl+C twice the quit, as before", () => {
    const h = afterTurn(LATE_STOP_MS + 1);
    h.press("escape", "escape");
    expect(dispatched(h)).toEqual([REWIND_LINE]);
    h.press("ctrl+c", "ctrl+c");
    expect(h.log.at(-1)).toBe("quit");
  });

  test("another key since the turn ended means the chord is meant: typing, then Esc Esc, rewinds", () => {
    const h = afterTurn(100);
    h.type("x");
    h.press("backspace");
    h.advance(100);
    h.press("escape", "escape");
    expect(dispatched(h)).toEqual([REWIND_LINE]);
    expect(h.toasts).not.toContain(LATE_STOP_HINT);
  });

  test("a session in which no turn ended keeps both chords", () => {
    const h = createComposerHarness({ commands: [{ name: "rewind", help: "", needsArgs: false }] });
    h.press("escape", "escape");
    expect(dispatched(h)).toEqual([REWIND_LINE]);
  });
});

// Second review of slice 3 (rubric-22): the message a stop put back in the
// composer was cleared by a second Ctrl+C a second later, under a footer
// that still said it was back.
describe("Ctrl+C again just after a stop", () => {
  /** A stop by Ctrl+C; the turn ended `after` ms later and `back` came back. */
  function stoppedWith(back: string, after = 0) {
    const h = createComposerHarness({ state: { busy: true } });
    h.press("ctrl+c");
    h.advance(after);
    h.state.turnEndedAt = h.state.now;
    h.model.setDraft(back);
    return h;
  }

  test("the returned text stays, and the key says why", () => {
    const h = stoppedWith("queued one", 400);
    h.advance(1000);
    h.press("ctrl+c");
    expect(h.text()).toBe("queued one");
    expect(h.toasts.at(-1)).toBe(STOPPED_KEPT_HINT);
    expect(h.log).not.toContain("quit");
  });

  test("once the moment has passed, or after another key, Ctrl+C clears the draft as before", () => {
    const late = stoppedWith("queued one");
    late.advance(LATE_STOP_MS + 1);
    late.press("ctrl+c");
    expect(late.text()).toBe("");
    const typed = stoppedWith("queued one");
    typed.advance(200);
    typed.type("!");
    typed.press("ctrl+c");
    expect(typed.text()).toBe("");
  });

  test("a turn that ended by itself: Ctrl+C on a draft clears it, as before", () => {
    const h = createComposerHarness({ state: { busy: true } });
    h.type("my draft");
    h.finishTurn();
    h.advance(300);
    h.press("ctrl+c");
    expect(h.text()).toBe("");
  });

  test("`stopping the turn` is said before the stop, so what a stop that ends at once says is the last line", () => {
    const said: string[] = [];
    const h = createComposerHarness({ state: { busy: true }, events: { onStop: () => void said.push("stopped · your queued message is back in the composer"), onToast: (text) => void said.push(text) } });
    h.press("ctrl+c");
    expect(said).toEqual([STOPPING_HINT, "stopped · your queued message is back in the composer"]);
  });
});
