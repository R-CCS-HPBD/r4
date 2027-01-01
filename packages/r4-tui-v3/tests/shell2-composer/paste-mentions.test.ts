/**
 * UX-S2: paste chips and `@file` mentions in the composer.
 */
import { describe, expect, test } from "bun:test";

import { createComposerHarness } from "../../src/shell2/composer";

const BIG = "line 1\nline 2\nline 3\nline 4";
const CHIP = "[Pasted text #1 ~4 lines]";

describe("paste chips", () => {
  test("a small paste is plain text", () => {
    const h = createComposerHarness();
    h.paste("two words");
    expect(h.text()).toBe("two words");
  });

  test("a paste of three lines or more becomes one chip at the caret; Enter sends the pasted text", () => {
    const h = createComposerHarness();
    h.type("explain  please");
    for (let i = 0; i < 7; i += 1) h.press("left");
    h.paste(BIG);
    expect(h.text()).toBe(`explain ${CHIP} please`);
    h.press("enter");
    expect(h.sent).toEqual([`explain ${BIG} please`]);
  });

  test("a long single line is a chip too", () => {
    const h = createComposerHarness();
    h.paste("x".repeat(200));
    expect(h.text()).toBe("[Pasted text #1 ~1 lines]");
    h.press("enter");
    expect(h.sent).toEqual(["x".repeat(200)]);
  });

  test("Windows line ends are normalised before the chip counts lines", () => {
    const h = createComposerHarness();
    h.paste("a\r\nb\r\nc");
    expect(h.text()).toBe("[Pasted text #1 ~3 lines]");
    h.press("enter");
    expect(h.sent).toEqual(["a\nb\nc"]);
  });

  test("one Backspace inside a chip removes the whole chip (and its trailing blank), caret at the cut", () => {
    const h = createComposerHarness();
    h.type("see ");
    h.paste(BIG);
    h.type(" ok");
    for (let i = 0; i < 5; i += 1) h.press("left");
    h.press("backspace");
    expect(h.text()).toBe("see ok");
    expect(h.editor.caret()).toBe(4);
    h.press("enter");
    expect(h.sent).toEqual(["see ok"]);
  });

  test("two chips expand by identity: removing the first never shifts the second onto its paste", () => {
    const h = createComposerHarness();
    h.paste(BIG);
    h.type(" ");
    h.paste("second\npaste\nhere");
    h.press("home", "right", "backspace");
    expect(h.text()).toBe("[Pasted text #2 ~3 lines]");
    h.press("enter");
    expect(h.sent).toEqual(["second\npaste\nhere"]);
  });

  test("a queued message carries the pasted text, and so does the history", () => {
    const h = createComposerHarness({ state: { busy: true } });
    h.paste(BIG);
    h.press("enter");
    expect(h.state.queued).toEqual([BIG]);
    expect(h.history.list()).toEqual([BIG]);
  });

  test("Ctrl+E hands the editor the pasted text, never a bare chip", () => {
    const seen: string[] = [];
    const h = createComposerHarness({
      editor: (text) => {
        seen.push(text);
        return { ok: true, text };
      },
    });
    h.paste(BIG);
    h.press("ctrl+e");
    expect(seen).toEqual([BIG]);
    expect(h.text()).toBe(BIG);
  });

  test("a chip typed by hand after its draft was sent is literal text", () => {
    const h = createComposerHarness();
    h.paste(BIG);
    h.press("enter");
    h.type(CHIP);
    h.press("enter");
    expect(h.sent).toEqual([BIG, CHIP]);
  });
});

describe("@file mentions", () => {
  const files = ["data/picks.csv", "data/stations.csv", "fit.py"];

  test("`@` + text lists matching files; Tab completes the highlighted one", () => {
    const h = createComposerHarness({ files });
    h.type("read @pick");
    const popup = h.model.view().popup;
    expect(popup?.kind).toBe("mention");
    // 2026-12-24 (audit G36): the name is the label, the directory the detail.
    expect(popup?.rows).toEqual([{ label: "@picks.csv", detail: "data/", path: "data/picks.csv" }]);
    h.press("tab");
    expect(h.text()).toBe("read @data/picks.csv ");
    expect(h.model.view().popup).toBeNull();
  });

  test("Enter completes instead of sending while the list is open", () => {
    const h = createComposerHarness({ files });
    h.type("@data");
    h.press("down", "enter");
    expect(h.text()).toBe("@data/stations.csv ");
    expect(h.sent).toEqual([]);
    h.press("enter");
    expect(h.sent).toEqual(["@data/stations.csv"]);
  });

  test("a `#L10-L20` range typed after the query survives completion", () => {
    const h = createComposerHarness({ files });
    h.type("@fit#L10-L20");
    h.press("tab");
    expect(h.text()).toBe("@fit.py#L10-L20 ");
  });

  test("one Backspace inside a completed mention removes it whole", () => {
    const h = createComposerHarness({ files });
    h.type("see @fit");
    h.press("tab");
    h.type("now");
    for (let i = 0; i < 6; i += 1) h.press("left");
    h.press("backspace");
    expect(h.text()).toBe("see now");
  });

  test("Esc closes the list and keeps the text; an e-mail address opens none", () => {
    const h = createComposerHarness({ files });
    h.type("@da");
    h.press("escape");
    expect(h.model.view().popup).toBeNull();
    expect(h.text()).toBe("@da");
    expect(h.log).toEqual([]);
    const mail = createComposerHarness({ files });
    mail.type("write to a@data");
    expect(mail.model.view().popup).toBeNull();
  });
});

describe("setDraft (the host seeds the composer)", () => {
  test("replaces the draft and reopens completion for it", () => {
    const h = createComposerHarness({ commands: [{ name: "status", help: "health", needsArgs: false }] });
    h.type("old");
    h.model.setDraft("/sta");
    expect(h.text()).toBe("/sta");
    expect(h.model.view().popup?.rows).toHaveLength(1);
  });
});
