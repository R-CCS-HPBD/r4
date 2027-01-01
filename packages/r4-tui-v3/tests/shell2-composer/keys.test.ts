/**
 * UX-S2: the composer's keys (plan §2.7): Esc Esc stops, Shift+Tab cycles
 * the mode with the autopilot notice, Ctrl+C, Tab, `?`, the global chords,
 * shell mode, `$EDITOR`, a read-only Thread.
 */
import { describe, expect, test } from "bun:test";

import { CTRL_C_WINDOW_MS } from "../../src/lib/tui-parity";

import {
  AUTOPILOT_NOTICE,
  NO_SHELL_HINT,
  QUIT_HINT,
  QUIT_HINT_CTRL_D,
  QUIT_WINDOW_MS,
  REWIND_LINE,
  STOPPING_HINT,
  chordOf,
  createComposerHarness,
  keyOf,
  nextMode,
} from "../../src/shell2/composer";

describe("chords", () => {
  test("a key event has one chord name", () => {
    expect(chordOf({ name: "return", sequence: "\r" })).toBe("enter");
    expect(chordOf({ name: "return", meta: true, sequence: "\x1b\r" })).toBe("alt+enter");
    expect(chordOf({ name: "return", option: true })).toBe("alt+enter");
    expect(chordOf({ name: "return", shift: true })).toBe("shift+enter");
    expect(chordOf({ name: "tab", shift: true, sequence: "\x1b[Z" })).toBe("shift+tab");
    expect(chordOf({ name: "linefeed", sequence: "\n" })).toBe("ctrl+j");
    expect(chordOf({ name: "j", ctrl: true })).toBe("ctrl+j");
    expect(chordOf({ name: "up", sequence: "\x1b[A" })).toBe("up");
    expect(chordOf({ name: "escape", sequence: "\x1b" })).toBe("escape");
  });

  test("a typed character is its own chord, whatever Shift says", () => {
    expect(chordOf({ name: "?", shift: true, sequence: "?" })).toBe("?");
    expect(chordOf({ name: "/", sequence: "/" })).toBe("/");
    expect(chordOf({ name: "a", shift: true, sequence: "A" })).toBe("A");
    expect(chordOf({ name: "漢", sequence: "漢" })).toBe("漢");
  });

  test("keyOf builds the event a chord names", () => {
    for (const chord of ["enter", "shift+tab", "alt+enter", "ctrl+r", "up", "escape", "a", "?", "ctrl+j"]) {
      expect(chordOf(keyOf(chord))).toBe(chord);
    }
  });
});

describe("Esc Esc stops the running turn", () => {
  test("one Esc arms and says so; the second within a second stops", () => {
    const h = createComposerHarness({ state: { busy: true } });
    h.press("escape");
    expect(h.log).toEqual(["toast:press Esc again to stop"]);
    h.advance(400);
    h.press("escape");
    expect(h.log).toEqual(["toast:press Esc again to stop", "stop"]);
  });

  test("a second Esc after the window only arms again: a stray Esc never stops a long turn", () => {
    const h = createComposerHarness({ state: { busy: true } });
    h.press("escape");
    h.advance(1500);
    h.press("escape");
    expect(h.log.filter((entry) => entry === "stop")).toEqual([]);
  });

  test("the draft survives a stop", () => {
    const h = createComposerHarness({ state: { busy: true } });
    h.type("half a thought");
    h.press("escape", "escape");
    expect(h.log).toContain("stop");
    expect(h.text()).toBe("half a thought");
  });

  test("Esc mashed right after the stop is swallowed, then Esc is the host's again", () => {
    const h = createComposerHarness({ state: { busy: true } });
    h.press("escape", "escape");
    h.advance(200);
    h.press("escape");
    expect(h.log.filter((entry) => entry === "escape")).toEqual([]);
    h.advance(1200);
    h.press("escape");
    expect(h.log.at(-1)).toBe("escape");
  });

  // 2026-12-24 (audit G34): Esc on a typed draft clears it, as the classic
  // composer did; before, the draft stayed and Esc did nothing at all.
  test("Esc on an idle prompt with a draft stops nothing: it clears the draft, and Up brings it back", () => {
    const h = createComposerHarness();
    h.type("draft");
    h.press("escape", "escape");
    expect(h.log).toEqual(["escape", "toast:draft cleared · ↑ brings it back", "escape"]);
    expect(h.text()).toBe("");
    h.press("up");
    expect(h.text()).toBe("draft");
  });

  test("Esc that closed something of the host's leaves the draft", () => {
    const h = createComposerHarness({ events: { onEscape: () => true } });
    h.type("draft");
    h.press("escape");
    expect(h.text()).toBe("draft");
    expect(h.toasts).toEqual([]);
  });

  test("C5: Esc Esc on an idle, EMPTY composer is the classic rewind: `/rewind` through the slash port", () => {
    const h = createComposerHarness();
    h.press("escape");
    h.advance(200);
    h.press("escape");
    expect(h.log).toEqual(["escape"]);
    expect((h.slash as unknown as { dispatched: string[] }).dispatched).toEqual([REWIND_LINE]);
  });

  test("C5: two Esc too far apart, or another key between them, is no rewind", () => {
    const slow = createComposerHarness();
    slow.press("escape");
    slow.advance(2000);
    slow.press("escape");
    expect((slow.slash as unknown as { dispatched: string[] }).dispatched).toEqual([]);
    const between = createComposerHarness();
    between.press("escape", "tab", "escape");
    expect((between.slash as unknown as { dispatched: string[] }).dispatched).toEqual([]);
  });

  test("a key another layer used between two Esc (the Esc that closed a page) breaks the pair", () => {
    const h = createComposerHarness();
    h.press("escape");
    h.advance(100);
    h.model.keyElsewhere();
    h.advance(100);
    h.press("escape");
    expect((h.slash as unknown as { dispatched: string[] }).dispatched).toEqual([]);
  });

  test("R3: an Esc that closed a page is not the first of a rewind; the next pair is", () => {
    let open = true;
    const h = createComposerHarness({
      events: {
        onEscape: () => {
          const closed = open;
          open = false;
          return closed;
        },
      },
    });
    const dispatched = (): string[] => (h.slash as unknown as { dispatched: string[] }).dispatched;
    h.press("escape");
    h.advance(200);
    h.press("escape");
    expect(dispatched()).toEqual([]);
    h.advance(200);
    h.press("escape");
    expect(dispatched()).toEqual([REWIND_LINE]);
  });

  test("C5: the Esc that stops a turn and the mashed Esc after it never rewind", () => {
    const h = createComposerHarness({ state: { busy: true } });
    h.press("escape", "escape");
    h.advance(100);
    h.press("escape", "escape");
    expect((h.slash as unknown as { dispatched: string[] }).dispatched).toEqual([]);
  });

  test("R4_ESC_INTERRUPT_TAPS: one tap or three", () => {
    const one = createComposerHarness({ state: { busy: true }, escTaps: 1 });
    one.press("escape");
    expect(one.log).toEqual(["stop"]);
    const three = createComposerHarness({ state: { busy: true }, escTaps: 3 });
    three.press("escape", "escape");
    expect(three.log.filter((entry) => entry === "stop")).toEqual([]);
    three.press("escape");
    expect(three.log.at(-1)).toBe("stop");
  });

  test("an open completion popup takes the first Esc, not the stop chord", () => {
    const h = createComposerHarness({
      state: { busy: true },
      commands: [{ name: "status", help: "health", needsArgs: false }],
    });
    h.type("/st");
    h.press("escape");
    expect(h.model.view().popup).toBeNull();
    expect(h.log).toEqual([]);
  });
});

describe("Shift+Tab cycles the mode (ADR-104)", () => {
  test("chat → plan → autopilot → chat", () => {
    expect(nextMode("chat")).toBe("plan");
    expect(nextMode("plan")).toBe("autopilot");
    expect(nextMode("autopilot")).toBe("chat");
    expect(nextMode("legacy")).toBe("chat");
    const h = createComposerHarness();
    h.press("shift+tab", "shift+tab", "shift+tab");
    expect(h.log).toEqual(["mode:plan", "mode:autopilot", "mode:chat"]);
  });

  test("entering autopilot shows a notice that stays until the next key, however long that takes", () => {
    const h = createComposerHarness({ state: { mode: "plan" } });
    h.press("shift+tab");
    expect(h.notice()).toBe(AUTOPILOT_NOTICE);
    expect(h.model.view().notice).toBe(AUTOPILOT_NOTICE);
    h.advance(60_000);
    expect(h.notice()).toBe(AUTOPILOT_NOTICE);
    h.type("x");
    expect(h.notice()).toBeNull();
    expect(h.text()).toBe("x");
  });

  test("plan and chat show no notice; leaving autopilot removes it", () => {
    const h = createComposerHarness();
    h.press("shift+tab");
    expect(h.notice()).toBeNull();
    h.press("shift+tab");
    expect(h.notice()).toBe(AUTOPILOT_NOTICE);
    h.press("shift+tab");
    expect(h.notice()).toBeNull();
  });

  test("autopilot entered another way (/mode, a plan card) shows the notice too", () => {
    const h = createComposerHarness();
    h.model.modeChanged("autopilot", "chat");
    expect(h.notice()).toBe(AUTOPILOT_NOTICE);
  });

  test("a session that opens in autopilot gets no notice: nothing was entered", () => {
    const h = createComposerHarness({ state: { mode: "autopilot" } });
    h.model.modeChanged("autopilot", undefined);
    expect(h.notice()).toBeNull();
  });

  test("the mode cycle never touches the draft", () => {
    const h = createComposerHarness();
    h.type("keep me");
    h.press("shift+tab");
    expect(h.text()).toBe("keep me");
  });
});

describe("Ctrl+C", () => {
  test("clears the draft, which stays recallable with Up", () => {
    const h = createComposerHarness();
    h.type("never mind");
    h.press("ctrl+c");
    expect(h.text()).toBe("");
    expect(h.log).toEqual([]);
    h.press("up");
    expect(h.text()).toBe("never mind");
  });

  test("twice on an empty composer quits; once only says how", () => {
    const h = createComposerHarness();
    h.press("ctrl+c");
    expect(h.log).toEqual([`toast:${QUIT_HINT}`]);
    h.advance(300);
    h.press("ctrl+c");
    expect(h.log.at(-1)).toBe("quit");
  });

  test("two presses more than the classic window (2 s) apart do not quit", () => {
    const h = createComposerHarness();
    h.press("ctrl+c");
    h.advance(QUIT_WINDOW_MS + 1);
    h.press("ctrl+c");
    expect(h.log).not.toContain("quit");
  });

  test("K1: the quit window is the classic one (CTRL_C_WINDOW_MS, 2 s): 1.5 s apart still quits", () => {
    expect(QUIT_WINDOW_MS).toBe(CTRL_C_WINDOW_MS);
    const h = createComposerHarness();
    h.press("ctrl+c");
    h.advance(1500);
    h.press("ctrl+c");
    expect(h.log.at(-1)).toBe("quit");
  });

  test("K1: during a turn, Ctrl+C on an empty composer stops the turn and never arms quit", () => {
    const h = createComposerHarness({ state: { busy: true } });
    h.press("ctrl+c");
    // The hint first: a stop that ends at once says its own last line.
    expect(h.log).toEqual([`toast:${STOPPING_HINT}`, "stop"]);
    expect(h.toasts).not.toContain(QUIT_HINT);
    // A second press right after (the turn has ended): only the first half of a quit.
    h.press("ctrl+c");
    expect(h.log.at(-1)).toBe(`toast:${QUIT_HINT}`);
    expect(h.log).not.toContain("quit");
  });

  test("K1: a turn that has not ended after its stop: Ctrl+C is the quit chord again (a hung turn can be left)", () => {
    // The host's stop is asked but the turn keeps running.
    const h = createComposerHarness({ state: { busy: true }, events: { onStop: () => undefined } });
    h.press("ctrl+c");
    expect(h.toasts).toEqual([STOPPING_HINT]);
    h.press("ctrl+c");
    expect(h.toasts.at(-1)).toBe(QUIT_HINT);
    h.press("ctrl+c");
    expect(h.log.at(-1)).toBe("quit");
  });

  test("K1: during a turn, Ctrl+C with a draft clears the draft and does not stop", () => {
    const h = createComposerHarness({ state: { busy: true } });
    h.type("also plot it");
    h.press("ctrl+c");
    expect(h.text()).toBe("");
    expect(h.log).not.toContain("stop");
  });

  test("Ctrl+D twice on an idle, empty composer quits; with a draft it is the text input's", () => {
    const h = createComposerHarness();
    h.press("ctrl+d");
    expect(h.log).toEqual([`toast:${QUIT_HINT_CTRL_D}`]);
    h.advance(300);
    h.press("ctrl+d");
    expect(h.log.at(-1)).toBe("quit");
    const typed = createComposerHarness();
    typed.type("x");
    expect(typed.model.key(keyOf("ctrl+d"))).toBe(false);
    const busy = createComposerHarness({ state: { busy: true } });
    expect(busy.model.key(keyOf("ctrl+d"))).toBe(false);
    expect(busy.log).toEqual([]);
  });

  test("clearing a draft is not half of a quit", () => {
    const h = createComposerHarness();
    h.type("x");
    h.press("ctrl+c", "ctrl+c");
    expect(h.log).not.toContain("quit");
  });
});

describe("Tab, ? and the global chords", () => {
  test("Tab on an empty composer focuses the Thread; with input it never types a tab", () => {
    const h = createComposerHarness();
    h.press("tab");
    expect(h.log).toEqual(["focus-thread"]);
    h.type("abc");
    h.press("tab");
    expect(h.text()).toBe("abc");
    expect(h.log).toEqual(["focus-thread"]);
  });

  test("`?` on an empty composer opens help; inside text it is a character", () => {
    const h = createComposerHarness();
    h.press("?");
    expect(h.log).toEqual(["help"]);
    expect(h.text()).toBe("");
    h.type("why?");
    expect(h.text()).toBe("why?");
    expect(h.log).toEqual(["help"]);
  });

  test("the plan's global chords are forwarded and never edit the draft", () => {
    const h = createComposerHarness();
    h.type("draft");
    h.press("ctrl+t", "ctrl+k", "ctrl+g", "ctrl+o", "ctrl+p", "f1");
    expect(h.log).toEqual(["global:ctrl+t", "global:ctrl+k", "global:ctrl+g", "global:ctrl+o", "global:ctrl+p", "global:f1"]);
    expect(h.text()).toBe("draft");
  });
});

describe("shell mode", () => {
  test("`!command` goes to the host's shell, not to the model, and is recalled with its `!`", () => {
    const h = createComposerHarness();
    h.type("!ls -la data/");
    expect(h.model.view().shell).toBe(true);
    h.press("enter");
    expect(h.log).toEqual(["shell:ls -la data/"]);
    expect(h.sent).toEqual([]);
    h.press("up");
    expect(h.text()).toBe("!ls -la data/");
  });

  test("a `!command` opens no completion popup", () => {
    const h = createComposerHarness({ files: ["data/picks.csv"] });
    h.type("!cat @da");
    expect(h.model.view().popup).toBeNull();
  });

  test("a bare `!` runs nothing", () => {
    const h = createComposerHarness();
    h.type("!");
    h.press("enter");
    expect(h.log).toEqual([]);
  });

  test("a host without a shell refuses by name and keeps the draft", () => {
    const h = createComposerHarness({ noShell: true });
    h.type("!ls");
    h.press("enter");
    expect(h.toasts).toEqual([NO_SHELL_HINT]);
    expect(h.text()).toBe("!ls");
  });
});

describe("$EDITOR (Ctrl+E)", () => {
  test("the edited text replaces the draft", () => {
    const seen: string[] = [];
    const h = createComposerHarness({
      editor: (text) => {
        seen.push(text);
        return { ok: true, text: "rewritten\nin vim" };
      },
    });
    h.type("first try");
    h.press("ctrl+e");
    expect(seen).toEqual(["first try"]);
    expect(h.text()).toBe("rewritten\nin vim");
  });

  test("a failed or missing editor is a toast and the draft stays", () => {
    const h = createComposerHarness({ editor: () => ({ ok: false, error: "vim exited with status 1" }) });
    h.type("keep");
    h.press("ctrl+e");
    expect(h.toasts).toEqual(["vim exited with status 1"]);
    expect(h.text()).toBe("keep");
  });
});

describe("a read-only Thread", () => {
  test("the row says so, nothing types, Esc goes up", () => {
    const h = createComposerHarness({ state: { readOnly: "read-only child · esc back" } });
    h.type("abc");
    h.press("enter", "shift+tab");
    expect(h.text()).toBe("");
    expect(h.log).toEqual([]);
    expect(h.lines(80)).toEqual(["   read-only child · esc back"]);
    h.press("escape");
    expect(h.log).toEqual(["escape"]);
  });

  test("the global chords still pass, and a paste is dropped", () => {
    const h = createComposerHarness({ state: { readOnly: "read-only step · esc back" } });
    h.press("ctrl+t");
    h.paste("pasted");
    expect(h.log).toEqual(["global:ctrl+t"]);
    expect(h.text()).toBe("");
  });
});
