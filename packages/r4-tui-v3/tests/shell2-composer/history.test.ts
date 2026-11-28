/**
 * UX-S2: prompt history (Up and Down on an empty composer, plan §2.7) and
 * the Ctrl+R history search.
 */
import { describe, expect, test } from "bun:test";

import { createComposerHarness } from "../../src/shell2/composer";

const HISTORY = ["fit the residuals", "plot the histogram", "summarise the three papers"];

describe("Up and Down", () => {
  test("Up on an empty composer recalls the newest prompt, then older ones", () => {
    const h = createComposerHarness({ history: HISTORY });
    h.press("up");
    expect(h.text()).toBe("summarise the three papers");
    h.press("up", "up");
    expect(h.text()).toBe("fit the residuals");
    h.press("up");
    expect(h.text()).toBe("fit the residuals");
  });

  test("Down walks back to the newest and then to the empty composer", () => {
    const h = createComposerHarness({ history: HISTORY });
    h.press("up", "up", "down");
    expect(h.text()).toBe("summarise the three papers");
    h.press("down");
    expect(h.text()).toBe("");
    h.press("down");
    expect(h.text()).toBe("");
  });

  test("a sent message is the next Up", () => {
    const h = createComposerHarness({ history: HISTORY });
    h.type("new prompt");
    h.press("enter", "up");
    expect(h.text()).toBe("new prompt");
  });

  test("an edited recalled entry is the user's draft: Up moves the caret, it does not replace the text", () => {
    const h = createComposerHarness({ history: HISTORY });
    h.press("up");
    h.type("!");
    h.press("up");
    expect(h.text()).toBe("summarise the three papers!");
  });

  test("a recalled multi-line entry still browses (Up is not a caret move inside it)", () => {
    const h = createComposerHarness({ history: ["older", "line one\nline two"] });
    h.press("up");
    expect(h.text()).toBe("line one\nline two");
    h.press("up");
    expect(h.text()).toBe("older");
  });

  test("a recalled slash command opens no popup, so Up keeps browsing", () => {
    const h = createComposerHarness({
      history: ["older", "/teamup list"],
      commands: [{ name: "teamup list", help: "list team-ups", needsArgs: false }],
    });
    h.press("up");
    expect(h.model.view().popup).toBeNull();
    h.press("up");
    expect(h.text()).toBe("older");
  });

  test("with no history Up does nothing", () => {
    const h = createComposerHarness();
    h.press("up", "down");
    expect(h.text()).toBe("");
    expect(h.log).toEqual([]);
  });

  test("slash and shell lines are recorded too; a repeat moves to the newest slot", () => {
    const h = createComposerHarness({ history: ["a", "b"] });
    h.type("/status");
    h.press("enter");
    h.type("!ls");
    h.press("enter");
    h.type("a");
    h.press("enter");
    expect(h.history.list()).toEqual(["b", "/status", "!ls", "a"]);
  });
});

describe("Ctrl+R history search", () => {
  test("typing narrows to the newest match; Enter takes it into the composer", () => {
    const h = createComposerHarness({ history: HISTORY });
    h.type("draft");
    h.press("ctrl+r");
    expect(h.model.view().search).toEqual({ query: "", match: "summarise the three papers" });
    h.type("the");
    expect(h.model.view().search?.match).toBe("summarise the three papers");
    expect(h.lines(80)[0]).toBe("   history search 'the': summarise the three papers");
    h.press("enter");
    expect(h.text()).toBe("summarise the three papers");
    expect(h.model.view().search).toBeNull();
    expect(h.sent).toEqual([]);
  });

  test("Ctrl+R again steps to the next older match", () => {
    const h = createComposerHarness({ history: HISTORY });
    h.press("ctrl+r");
    h.type("the");
    h.press("ctrl+r");
    expect(h.model.view().search?.match).toBe("plot the histogram");
    h.press("ctrl+r", "ctrl+r");
    expect(h.model.view().search?.match).toBe("fit the residuals");
  });

  test("Esc, Ctrl+G and Ctrl+C give the draft back", () => {
    for (const cancel of ["escape", "ctrl+g", "ctrl+c"]) {
      const h = createComposerHarness({ history: HISTORY });
      h.type("my draft");
      h.press("ctrl+r");
      h.type("plot");
      h.press(cancel);
      expect(h.text()).toBe("my draft");
      expect(h.log).toEqual([]);
    }
  });

  test("no match says so, and Enter keeps the draft the search started from", () => {
    const h = createComposerHarness({ history: HISTORY });
    h.type("kept");
    h.press("ctrl+r");
    h.type("zzz");
    expect(h.lines(80)[0]).toBe("   history search 'zzz': no match");
    h.press("enter");
    expect(h.text()).toBe("kept");
  });

  test("Esc during a search never counts toward stopping the turn", () => {
    const h = createComposerHarness({ history: HISTORY, state: { busy: true } });
    h.press("ctrl+r", "escape", "escape");
    // The first Esc left the search; only the second is a stop tap.
    expect(h.log).toEqual(["toast:press Esc again to stop"]);
  });
});
