/**
 * UX-S2: Enter sends, Enter during a turn queues, Up on an empty composer
 * takes the last queued message back (plan §2.5 "Queue", §2.7).
 */
import { describe, expect, test } from "bun:test";

import { createComposerHarness, createComposerModel } from "../../src/shell2/composer";

describe("send", () => {
  test("Enter sends the trimmed draft and empties the composer", () => {
    const h = createComposerHarness();
    h.type("  fit the residuals ");
    h.press("enter");
    expect(h.sent).toEqual(["fit the residuals"]);
    expect(h.text()).toBe("");
  });

  test("Enter on an empty or blank composer sends nothing", () => {
    const h = createComposerHarness();
    h.press("enter");
    h.type("   ");
    h.press("enter");
    expect(h.log).toEqual([]);
  });

  test("Alt+Enter, Ctrl+J and Shift+Enter add a line; the message is sent whole", () => {
    const h = createComposerHarness();
    h.type("one");
    h.press("alt+enter");
    h.type("two");
    h.press("ctrl+j");
    h.type("three");
    h.press("shift+enter");
    h.type("four");
    expect(h.text()).toBe("one\ntwo\nthree\nfour");
    h.press("enter");
    expect(h.sent).toEqual(["one\ntwo\nthree\nfour"]);
  });

  test("a legacy terminal's linefeed key is Ctrl+J", () => {
    const h = createComposerHarness();
    h.type("a");
    expect(h.model.key({ name: "linefeed", sequence: "\n" })).toBe(true);
    expect(h.text()).toBe("a\n");
  });
});

describe("queue while a turn runs", () => {
  test("Enter queues instead of sending, and the host's queue is drawn dim above the prompt", () => {
    const h = createComposerHarness({ state: { busy: true } });
    h.type("also plot the histogram");
    h.press("enter");
    expect(h.sent).toEqual([]);
    expect(h.state.queued).toEqual(["also plot the histogram"]);
    expect(h.text()).toBe("");
    const lines = h.lines(80);
    expect(lines[0]).toMatch(/^ {3}› also plot the histogram +\(queued · ↑ to edit\)$/);
    expect(lines[1]).toBe(" › Message R4…");
  });

  test("the queue is the host's: the composer shows what the host holds", () => {
    const h = createComposerHarness({ state: { busy: true, queued: ["from another console"] } });
    expect(h.lines(80)[0]).toContain("from another console");
  });

  test("more than three queued: three rows, the first counts the hidden ones, Up names the last", () => {
    const h = createComposerHarness({ state: { busy: true, queued: ["q1", "q2", "q3", "q4", "q5"] } });
    const rows = h.lines(80).slice(0, -1);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("› q3");
    expect(rows[0]).toContain("(+2 more queued)");
    expect(rows[2]).toContain("› q5");
    expect(rows[2]).toContain("(queued · ↑ to edit)");
  });

  test("Up on an empty composer takes the LAST queued message back to edit", () => {
    const h = createComposerHarness({ state: { busy: true } });
    h.type("first");
    h.press("enter");
    h.type("second");
    h.press("enter");
    h.press("up");
    expect(h.text()).toBe("second");
    expect(h.state.queued).toEqual(["first"]);
    expect(h.log).toContain("takeback:second");
  });

  test("the taken-back message can be edited and queued again", () => {
    const h = createComposerHarness({ state: { busy: true } });
    h.type("plot the histogram");
    h.press("enter", "up");
    h.type(" in log scale");
    h.press("enter");
    expect(h.state.queued).toEqual(["plot the histogram in log scale"]);
  });

  test("Up takes back before it recalls history", () => {
    const h = createComposerHarness({ state: { busy: true, queued: ["queued one"] }, history: ["old prompt"] });
    h.press("up");
    expect(h.text()).toBe("queued one");
    h.press("ctrl+c", "up");
    // The cleared draft is the newest history entry, then the older prompt.
    expect(h.text()).toBe("queued one");
    h.press("up");
    expect(h.text()).toBe("old prompt");
  });

  test("Up in a non-empty draft does not take back: it moves the caret", () => {
    const h = createComposerHarness({ state: { busy: true, queued: ["queued one"] } });
    h.type("typing");
    h.press("up");
    expect(h.text()).toBe("typing");
    expect(h.state.queued).toEqual(["queued one"]);
  });

  test("the turn ends: the host sends the oldest queued message", () => {
    const h = createComposerHarness({ state: { busy: true } });
    h.type("first");
    h.press("enter");
    h.type("second");
    h.press("enter");
    h.finishTurn();
    expect(h.sent).toEqual(["first"]);
    expect(h.state.queued).toEqual(["second"]);
  });

  test("a server-owned queue answers later: the message lands above what was typed meanwhile", async () => {
    let release: (text: string | undefined) => void = () => undefined;
    const h = createComposerHarness({ state: { busy: true, queued: ["remote one"] } });
    const model = createComposerModel({
      host: { busy: () => true, queued: () => ["remote one"], mode: () => "chat" },
      events: {
        onSend: () => true,
        onQueue: () => true,
        onTakeBack: () => new Promise<string | undefined>((resolve) => (release = resolve)),
        onStop: () => undefined,
        onModeCycle: () => undefined,
      },
      ports: {
        history: h.history,
        slash: h.slash,
        mentions: { rank: () => [] },
        externalEditor: { edit: () => ({ ok: false, error: "none" }) },
        now: () => 0,
        escTaps: 2,
      },
      editor: h.editor,
    });
    model.key({ name: "up" });
    h.editor.insert("typed meanwhile");
    model.edited();
    release("remote one");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.text()).toBe("remote one\ntyped meanwhile");
  });
});

describe("journey: queue and take back", () => {
  test("queue two, take one back, edit it, the turn ends, the rest is sent in order", () => {
    const h = createComposerHarness();
    h.type("fit the residuals");
    h.press("enter");
    h.state.busy = true;
    h.type("also plot the histogram");
    h.press("enter");
    h.type("and save it");
    h.press("enter");
    expect(h.lines(80).filter((line) => line.includes("queued"))).toHaveLength(2);
    h.press("up");
    expect(h.text()).toBe("and save it");
    h.type(" as png");
    h.press("enter");
    h.finishTurn();
    h.finishTurn();
    expect(h.sent).toEqual(["fit the residuals", "also plot the histogram", "and save it as png"]);
    expect(h.state.queued).toEqual([]);
    expect(h.lines(80)).toEqual([" › Message R4…"]);
  });
});
