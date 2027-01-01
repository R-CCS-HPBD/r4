/**
 * Next-shell parity 2026-12-24, lane chrome: the composer keys the classic
 * shell had and the next shell lacked. Ctrl+C stops a running `!command`
 * (audit G18), Ctrl+S parks and restores a draft (G19), Ctrl+Enter sends
 * the queued messages now (G20), Ctrl+B backgrounds the turn (keys row 2),
 * Ctrl+Up goes to the Thread with a draft (keys row 9), a `!command` draft
 * says what Enter does (G35), the `@` list counts its matches (G36).
 * Every case fails on the composer of 2026-12-23.
 */

import { describe, expect, test } from "bun:test";
import { QUIT_HINT, createComposerHarness } from "../../src/shell2/composer";
import { DRAFT_CLEARED_HINT, NOTHING_STASHED_HINT, RESTORED_HINT, STASHED_HINT, STOPPING_SHELL_HINT } from "../../src/shell2/composer/model";
import { MENTION_KEYS, SHELL_HINT } from "../../src/shell2/composer/render";
import { mentionRow } from "../../src/shell2/composer/completion";

describe("Ctrl+C with a `!command` running (G18)", () => {
  test("it stops the command first: the draft stays, nothing is armed, the turn is not touched", () => {
    const h = createComposerHarness({ state: { shellRunning: true, busy: true } });
    h.type("a draft");
    h.press("ctrl+c");
    expect(h.log).toEqual(["stop-shell", `toast:${STOPPING_SHELL_HINT}`]);
    expect(h.text()).toBe("a draft");
    expect(h.state.busy).toBe(true);
  });

  test("the press after the stop is the ordinary one; two more on an idle empty line quit", () => {
    const h = createComposerHarness({ state: { shellRunning: true } });
    h.press("ctrl+c");
    expect(h.state.shellRunning).toBe(false);
    h.press("ctrl+c");
    expect(h.log.at(-1)).toBe(`toast:${QUIT_HINT}`);
    h.press("ctrl+c");
    expect(h.log.at(-1)).toBe("quit");
  });

  test("a quit that was armed before the command started is not kept", () => {
    const h = createComposerHarness();
    h.press("ctrl+c");
    h.state.shellRunning = true;
    h.press("ctrl+c");
    expect(h.log).not.toContain("quit");
    h.press("ctrl+c");
    expect(h.log.at(-1)).toBe(`toast:${QUIT_HINT}`);
  });

  test("a host that cannot stop one keeps the old key", () => {
    const h = createComposerHarness({ state: { shellRunning: true }, events: { onStopShell: undefined } });
    h.press("ctrl+c");
    expect(h.log).toEqual([`toast:${QUIT_HINT}`]);
  });
});

describe("Ctrl+S parks a draft (G19)", () => {
  test("a typed draft is parked and the line is empty; on an empty line it comes back", () => {
    const h = createComposerHarness();
    h.type("half a thought");
    h.press("ctrl+s");
    expect(h.text()).toBe("");
    expect(h.toasts).toEqual([STASHED_HINT]);
    expect(h.model.view().stashed).toBe(1);
    h.type("an urgent one");
    h.press("enter");
    expect(h.sent).toEqual(["an urgent one"]);
    h.press("ctrl+s");
    expect(h.text()).toBe("half a thought");
    expect(h.toasts.at(-1)).toBe(RESTORED_HINT);
    expect(h.model.view().stashed).toBe(0);
  });

  test("parked drafts stack: the newest comes back first, and the toast counts", () => {
    const h = createComposerHarness();
    h.type("one");
    h.press("ctrl+s");
    h.type("two");
    h.press("ctrl+s");
    expect(h.toasts.at(-1)).toBe(`${STASHED_HINT} (2 stashed)`);
    h.press("ctrl+s");
    expect(h.text()).toBe("two");
    expect(h.toasts.at(-1)).toBe(`${RESTORED_HINT} (1 more stashed)`);
    h.press("ctrl+s");
    expect(h.toasts.at(-1)).toBe(`${STASHED_HINT} (2 stashed)`);
  });

  test("nothing parked: it says so and changes nothing", () => {
    const h = createComposerHarness();
    h.press("ctrl+s");
    expect(h.toasts).toEqual([NOTHING_STASHED_HINT]);
    expect(h.text()).toBe("");
  });

  test("a pasted block is parked as its text, not as its chip", () => {
    const h = createComposerHarness();
    const block = Array.from({ length: 30 }, (_, at) => `row ${at}`).join("\n");
    h.paste(block);
    h.press("ctrl+s", "ctrl+s");
    expect(h.text()).toBe(block);
  });
});

describe("Ctrl+Enter with messages queued (G20)", () => {
  test("the host is asked to send them now; the draft is not touched", () => {
    const h = createComposerHarness({ state: { busy: true, queued: ["one", "two"] } });
    h.type("still typing");
    h.press("ctrl+enter");
    expect(h.log).toEqual(["send-now:one|two"]);
    expect(h.text()).toBe("still typing");
  });

  test("with nothing queued it is a new line, as before", () => {
    const h = createComposerHarness({ state: { busy: true } });
    h.type("a");
    h.press("ctrl+enter");
    h.type("b");
    expect(h.text()).toBe("a\nb");
    expect(h.log).toEqual([]);
  });
});

describe("Ctrl+B (keys row 2)", () => {
  test("while a turn runs the host is told; idle, the key is the text input's own", () => {
    const busy = createComposerHarness({ state: { busy: true } });
    busy.press("ctrl+b");
    expect(busy.log).toEqual(["background"]);
    const idle = createComposerHarness();
    idle.type("ab");
    idle.press("ctrl+b");
    expect(idle.log).toEqual([]);
  });
});

describe("Ctrl+Up (keys row 9)", () => {
  test("goes to the Thread whatever the draft holds; Tab still needs an empty line", () => {
    const h = createComposerHarness();
    h.type("a draft");
    h.press("tab");
    expect(h.log).toEqual([]);
    h.press("ctrl+up");
    expect(h.log).toEqual(["focus-thread:direct"]);
    expect(h.text()).toBe("a draft");
  });
});

describe("Esc on a typed draft (G34)", () => {
  test("a pasted block comes back whole with Up", () => {
    const h = createComposerHarness();
    const block = Array.from({ length: 30 }, (_, at) => `row ${at}`).join("\n");
    h.paste(block);
    h.press("escape");
    expect(h.text()).toBe("");
    expect(h.toasts).toEqual([DRAFT_CLEARED_HINT]);
    h.press("up");
    expect(h.text()).toBe(block);
  });

  test("blanks alone are not a draft: the first Esc of a rewind pair is not spent on them", () => {
    const h = createComposerHarness();
    h.type("  ");
    h.press("escape");
    expect(h.toasts).toEqual([]);
    expect(h.text()).toBe("  ");
  });

  test("while a turn runs Esc is the stop chord and the draft stays", () => {
    const h = createComposerHarness({ state: { busy: true } });
    h.type("a draft");
    h.press("escape");
    expect(h.text()).toBe("a draft");
  });
});

describe("a `!command` draft (G35)", () => {
  test("the prompt has the shell glyph and a row says what Enter does", () => {
    const h = createComposerHarness();
    h.type("!ls -la");
    expect(h.model.view().shell).toBe(true);
    expect(h.lines(120)).toEqual([`     ${SHELL_HINT}`, " $ !ls -la"]);
    h.press("enter");
    expect(h.log).toEqual(["shell:ls -la"]);
    expect(h.lines(120)).toEqual([expect.stringMatching(/^ › /)]);
  });

  test("an ordinary draft has neither", () => {
    const h = createComposerHarness();
    h.type("ls -la");
    expect(h.lines(120)).toEqual([" › ls -la"]);
  });
});

describe("the `@file` list (G36)", () => {
  const files = ["data/raw/picks.csv", "data/picks-2025.csv", "picks.md", "fit.py"];

  test("each row is the name, then its directory; the row below counts the matches", () => {
    const h = createComposerHarness({ files });
    h.type("@pick");
    expect(h.lines(80)).toEqual([
      "   ▸ @picks.csv  data/raw/",
      "     @picks-2025.csv  data/",
      "     @picks.md",
      `     1 of 3 matches · ${MENTION_KEYS}`,
      " › @pick",
    ]);
    h.press("down");
    expect(h.lines(80)[3]).toBe(`     2 of 3 matches · ${MENTION_KEYS}`);
    h.press("tab");
    expect(h.text()).toBe("@data/picks-2025.csv ");
  });

  test("one match has no position; a directory keeps its own name", () => {
    const h = createComposerHarness({ files });
    h.type("@fit");
    expect(h.lines(80).at(-2)).toBe(`     1 match · ${MENTION_KEYS}`);
    expect(mentionRow("data/raw/")).toEqual({ label: "@raw/", detail: "data/", path: "data/raw/" });
    expect(mentionRow("fit.py")).toEqual({ label: "@fit.py", detail: "", path: "fit.py" });
  });

  test("a narrow list cuts the directory, never the name", () => {
    const h = createComposerHarness({ files: ["data/a/very/long/directory/of/the/workspace/picks.csv"] });
    h.type("@pick");
    const row = h.lines(30)[0] as string;
    expect(row).toStartWith("   ▸ @picks.csv  ");
    expect(row).toEndWith("…");
  });
});
