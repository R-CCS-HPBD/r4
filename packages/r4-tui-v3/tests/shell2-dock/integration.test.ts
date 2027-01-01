/**
 * The dock put together (lane UX-S3, integration): the controller on a
 * session runtime with a fake bridge, and the frame `composeScreen` lays
 * out with the dock's face. These tests need every module of
 * `src/shell2/dock`: they are not part of a worker task.
 *
 * The journeys of the lane's acceptance at the unit level: approve once,
 * always, reject with a note, answer a question; the Thread keeps at least
 * 12 rows at 80x24.
 */

import { describe, expect, it } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { openAsks } from "../../../r4-console-core/src/view/index";
import { DockController } from "../../src/shell2/state/dock";
import { initialNav } from "../../src/shell2/state/nav";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { type ScreenInput, composeScreen, screenRows } from "../../src/shell2/state/screen";
import { FakeBridge, initResult, settle } from "../shell2/helpers";
import { T0, approval, viewWith } from "./helpers";

const IDLE = { typing: false };

interface Rig {
  bridge: FakeBridge;
  runtime: SessionRuntime;
  dock: DockController;
  toasts: string[];
  changes: () => number;
}

async function rig(): Promise<Rig> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const runtime = new SessionRuntime({ bridge, now: () => T0 });
  const toasts: string[] = [];
  let changes = 0;
  const dock = new DockController(
    {
      answerApproval: (id, decision) => runtime.answerApproval(id, decision),
      answerQuestion: (id, answer) => runtime.answerQuestion(id, answer),
      submit: (text) => void runtime.submit(text),
      toast: (text) => void toasts.push(text),
    },
    () => (changes += 1),
  );
  await runtime.start();
  runtime.submit("fit the residuals");
  await settle();
  return { bridge, runtime, dock, toasts, changes: () => changes };
}

function askApproval(bridge: FakeBridge, id = 7): void {
  bridge.deliver({ event: { type: "tool_call", message: "", data: { name: "shell_exec", arguments: { command: "python fit.py" } } } });
  bridge.deliver({ approval_request: { id, tool: "shell_exec", description: "Run this command?", options: ["once", "always", "reject"] } });
}

function askQuestion(bridge: FakeBridge, options: string[], id = 3): void {
  bridge.deliver({ ask_user_request: { id, question: "Which velocity model?", options } });
}

function press(play: Rig, chords: readonly string[]): boolean[] {
  return chords.map((chord) => {
    const used = play.dock.key(play.runtime.view(), chord);
    play.dock.sync(play.runtime.view(), IDLE);
    return used;
  });
}

describe("DockController on a runtime", () => {
  it("approve once: the digit answers and the composer has the keys again", async () => {
    const play = await rig();
    askApproval(play.bridge);
    play.dock.sync(play.runtime.view(), IDLE);
    expect(play.dock.hasFocus()).toBe(true);
    expect(play.dock.face(play.runtime.view()).mode).toBe("card");
    expect(press(play, ["1"])).toEqual([true]);
    expect(play.bridge.sent).toEqual([{ approval_response: { id: "7", decision: "once" } }]);
    expect(openAsks(play.runtime.view())).toEqual([]);
    expect(play.dock.hasFocus()).toBe(false);
    expect(play.dock.face(play.runtime.view()).mode).toBe("none");
  });

  // 2026-12-30 (decision D1): a standing grant is asked for once more.
  it("approve always: arrows and Enter, then Enter on its own question", async () => {
    const play = await rig();
    askApproval(play.bridge);
    play.dock.sync(play.runtime.view(), IDLE);
    press(play, ["down", "enter"]);
    expect(play.bridge.sent).toEqual([]);
    expect(play.dock.face(play.runtime.view())).toMatchObject({ mode: "card", stage: "confirm", pending: "always" });
    press(play, ["enter"]);
    expect(play.bridge.sent).toEqual([{ approval_response: { id: "7", decision: "always" } }]);
  });

  // Finding rubric-01: `abc` typed towards the composer approved the command.
  it("letters answer nothing: the card stays, and a toast names its keys", async () => {
    const play = await rig();
    askApproval(play.bridge);
    play.dock.sync(play.runtime.view(), IDLE);
    expect(press(play, ["a", "b", "c", "y", "n"])).toEqual([true, true, true, true, true]);
    expect(play.bridge.sent).toEqual([]);
    expect(play.dock.hasFocus()).toBe(true);
    expect(play.toasts).toHaveLength(5);
    expect(play.toasts[0]).toBe("answer with 1-3 or ↑↓ enter · tab note · esc reject · ^G leaves the card");
  });

  it("reject with a note: the rejection, then the note as the next message", async () => {
    const play = await rig();
    askApproval(play.bridge);
    play.dock.sync(play.runtime.view(), IDLE);
    press(play, ["down", "down", "tab", "u", "s", "e", "space", "v", "e", "n", "v"]);
    expect(play.dock.face(play.runtime.view())).toMatchObject({ mode: "card", stage: "note", pending: "reject", note: "use venv" });
    expect(play.bridge.sent).toEqual([]);
    press(play, ["enter"]);
    expect(play.bridge.sent).toEqual([{ approval_response: { id: "7", decision: "reject" } }]);
    expect(play.runtime.queued()).toEqual(["use venv"]);
    expect(play.dock.hasFocus()).toBe(false);
  });

  it("Esc never rejects by itself: it asks, and Enter confirms", async () => {
    const play = await rig();
    askApproval(play.bridge);
    play.dock.sync(play.runtime.view(), IDLE);
    press(play, ["escape"]);
    expect(play.bridge.sent).toEqual([]);
    expect(play.dock.face(play.runtime.view()).stage).toBe("confirm");
    press(play, ["escape"]);
    expect(play.bridge.sent).toEqual([]);
    expect(play.dock.face(play.runtime.view()).stage).toBe("choose");
    press(play, ["escape", "enter"]);
    expect(play.bridge.sent).toEqual([{ approval_response: { id: "7", decision: "reject" } }]);
  });

  it("answer a question by digit, and one with no option by text", async () => {
    const play = await rig();
    askQuestion(play.bridge, ["1-D ak135", "3-D local"]);
    play.dock.sync(play.runtime.view(), IDLE);
    press(play, ["2"]);
    expect(play.bridge.sent).toEqual([{ ask_user_response: { id: "3", answer: "3-D local" } }]);
    askQuestion(play.bridge, [], 4);
    play.dock.sync(play.runtime.view(), IDLE);
    expect(play.dock.face(play.runtime.view())).toMatchObject({ mode: "card", stage: "note" });
    press(play, ["K", "M", "I", "enter"]);
    expect(play.bridge.sent[1]).toEqual({ ask_user_response: { id: "4", answer: "KMI" } });
  });

  it("no focus steal: an Ask that arrives while the user types is a row until Ctrl+G", async () => {
    const play = await rig();
    askApproval(play.bridge);
    play.dock.sync(play.runtime.view(), { typing: true });
    expect(play.dock.hasFocus()).toBe(false);
    expect(play.dock.face(play.runtime.view()).mode).toBe("row");
    expect(play.dock.key(play.runtime.view(), "1")).toBe(false);
    expect(play.bridge.sent).toEqual([]);
    play.dock.sync(play.runtime.view(), IDLE);
    expect(play.dock.hasFocus()).toBe(false);
    expect(play.dock.next(play.runtime.view())).toBe(true);
    expect(play.dock.hasFocus()).toBe(true);
    press(play, ["1"]);
    expect(play.bridge.sent).toEqual([{ approval_response: { id: "7", decision: "once" } }]);
  });

  it("Ctrl+G with no Ask says so; with one Ask it also gives the keys back", async () => {
    const play = await rig();
    expect(play.dock.next(play.runtime.view())).toBe(false);
    askApproval(play.bridge);
    play.dock.sync(play.runtime.view(), IDLE);
    expect(play.dock.next(play.runtime.view())).toBe(true);
    expect(play.dock.hasFocus()).toBe(false);
  });

  it("shell chords are not the dock's; a paste goes to the note", async () => {
    const play = await rig();
    expect(play.dock.paste("ignored")).toBe(false);
    askApproval(play.bridge);
    play.dock.sync(play.runtime.view(), IDLE);
    expect(press(play, ["ctrl+o", "pageup", "x"])).toEqual([false, false, true]);
    press(play, ["tab"]);
    expect(play.dock.paste("from the\nclipboard")).toBe(true);
    expect(play.dock.face(play.runtime.view()).note).toBe("from the clipboard");
  });

  it("onChange fires when the state changes, not on a key that does nothing", async () => {
    const play = await rig();
    askApproval(play.bridge);
    play.dock.sync(play.runtime.view(), IDLE);
    const before = play.changes();
    play.dock.key(play.runtime.view(), "x");
    play.dock.sync(play.runtime.view(), IDLE);
    expect(play.changes()).toBe(before);
    play.dock.key(play.runtime.view(), "down");
    expect(play.changes()).toBe(before + 1);
  });
});

describe("a sentence typed at a focused card (verifier, 2027-01-01)", () => {
  // On b1eb606fa `please wait` + Enter gave "you approved once": the
  // letters were refused with a hint, and the Enter that ended the sentence
  // answered the preselected `1 Yes, once`.
  interface Typist extends Rig {
    clock: { at: number };
  }
  const REFUSED = "that was not an answer (the text was not kept): 1-3 or ↑↓ then enter";

  /** A dock on a shell with a clock, its approval card read 2 s ago. */
  async function typist(): Promise<Typist> {
    const play = await rig();
    const clock = { at: T0 };
    const dock = new DockController({
      answerApproval: (id, decision) => play.runtime.answerApproval(id, decision),
      answerQuestion: (id, answer) => play.runtime.answerQuestion(id, answer),
      submit: (text) => void play.runtime.submit(text),
      toast: (text) => void play.toasts.push(text),
      now: () => clock.at,
      width: () => 120,
    });
    askApproval(play.bridge);
    dock.sync(play.runtime.view(), IDLE);
    clock.at += 2000;
    return { ...play, dock, clock };
  }

  /** One key `afterMs` after the one before, and the frame that follows. */
  function key(play: Typist, chord: string, afterMs: number): void {
    play.clock.at += afterMs;
    play.dock.key(play.runtime.view(), chord);
    play.dock.sync(play.runtime.view(), IDLE);
  }

  /** Type `text`, `gapMs` between keys (0: one burst), then Enter `enterMs` later. */
  function say(play: Typist, text: string, gapMs: number, enterMs = gapMs): void {
    for (const char of text) key(play, char === " " ? "space" : char, gapMs);
    key(play, "enter", enterMs);
  }

  for (const [gapMs, enterMs] of [
    [0, 0],
    [120, 300],
  ] as const) {
    it(`'please wait' + Enter (${gapMs} ms a key, Enter ${enterMs} ms later) answers nothing, and the card says what does`, async () => {
      const play = await typist();
      say(play, "please wait", gapMs, enterMs);
      expect(play.bridge.sent).toEqual([]);
      expect(play.dock.hasFocus()).toBe(true);
      expect(play.dock.face(play.runtime.view()).stage).toBe("choose");
      expect(play.toasts.at(-1)).toBe(REFUSED);
    });
  }

  it("Backspace, a side arrow, a scroll key or a shell chord in the sentence does not give Enter back", async () => {
    for (const chord of ["backspace", "left", "pageup", "ctrl+w", "shift+tab"]) {
      const play = await typist();
      for (const char of ["n", "o"]) key(play, char, 120);
      key(play, chord, 120);
      key(play, "enter", 300);
      expect(play.bridge.sent).toEqual([]);
    }
  });

  it("Esc is never held back: right after a letter it asks `reject?`, and the next Enter rejects", async () => {
    const play = await typist();
    for (const char of "please wait") key(play, char === " " ? "space" : char, 0);
    key(play, "escape", 0);
    expect(play.dock.face(play.runtime.view()).stage).toBe("confirm");
    key(play, "enter", 0);
    expect(play.bridge.sent).toEqual([{ approval_response: { id: "7", decision: "reject" } }]);
  });

  it("a digit inside the sentence is text, not option 1", async () => {
    const play = await typist();
    say(play, "wait 1 minute", 120);
    expect(play.bridge.sent).toEqual([]);
    expect(play.toasts.at(-1)).toBe(REFUSED);
  });

  it("an arrow is an explicit choice: Enter then answers the marked row", async () => {
    const play = await typist();
    say(play, "no", 120);
    expect(play.bridge.sent).toEqual([]);
    key(play, "down", 100);
    key(play, "up", 100);
    key(play, "enter", 100);
    expect(play.bridge.sent).toEqual([{ approval_response: { id: "7", decision: "once" } }]);
  });

  it("a deliberate digit answers, half a second after the refused letter", async () => {
    const play = await typist();
    key(play, "x", 0);
    key(play, "3", 500);
    expect(play.bridge.sent).toEqual([{ approval_response: { id: "7", decision: "reject" } }]);
  });

  it("Enter answers again once the refused keys are three seconds old with no key since", async () => {
    const play = await typist();
    key(play, "x", 0);
    key(play, "enter", 2000); // too soon, and it counts as a key
    key(play, "enter", 2000); // 2 s after that Enter: still too soon
    expect(play.bridge.sent).toEqual([]);
    key(play, "enter", 3000);
    expect(play.bridge.sent).toEqual([{ approval_response: { id: "7", decision: "once" } }]);
  });

  it("a letter on a standing grant's question: Enter then grants nothing", async () => {
    const play = await typist();
    key(play, "2", 0); // always → "…? enter confirms"
    expect(play.dock.face(play.runtime.view()).stage).toBe("confirm");
    say(play, "hm no", 120, 300);
    expect(play.bridge.sent).toEqual([]);
    expect(play.toasts.at(-1)).toBe("that was not an answer (the text was not kept): esc goes back, or wait a moment, then enter confirms");
    key(play, "enter", 3000);
    expect(play.bridge.sent).toEqual([{ approval_response: { id: "7", decision: "always" } }]);
  });

  it("on `reject?` Enter only refuses, so a letter before it holds nothing back", async () => {
    const play = await typist();
    key(play, "escape", 0);
    say(play, "ok", 120);
    expect(play.bridge.sent).toEqual([{ approval_response: { id: "7", decision: "reject" } }]);
  });

  it("a paste on the choices gets the hint, and the Enter after it answers nothing", async () => {
    const play = await typist();
    expect(play.dock.paste("yes but first check the header", play.runtime.view())).toBe(true);
    key(play, "enter", 50);
    expect(play.bridge.sent).toEqual([]);
    expect(play.toasts.at(-1)).toBe(REFUSED);
  });

  it("a single deliberate key is not held: Enter alone, a digit alone", async () => {
    const one = await typist();
    key(one, "enter", 0);
    expect(one.bridge.sent).toEqual([{ approval_response: { id: "7", decision: "once" } }]);
    const two = await typist();
    key(two, "1", 0);
    expect(two.bridge.sent).toEqual([{ approval_response: { id: "7", decision: "once" } }]);
  });
});

describe("composeScreen with the dock's face", () => {
  const tall = approval({ preview: Array.from({ length: 30 }, (_unused, index) => `line ${index + 1}`).join("\n") });

  function input(fields: Partial<ScreenInput>): ScreenInput {
    return { view: viewWith({ asks: [tall], blocks: 40 }), width: 80, height: 24, now: T0 + 14_000, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [], ...fields };
  }

  const card = { mode: "card", ask: tall, stage: "choose", selected: 0, note: "", more: 0 } as const;

  // UX review 2026-12-30 (rubric-03): a card that asks about more than the
  // half-screen cap shows takes rows from the Thread, down to its last 3.
  it("the tallest card takes the Thread down to 3 rows at 80x24, never fewer", () => {
    const screen = composeScreen(input({ dock: card }));
    expect(screenRows(screen)).toHaveLength(24);
    expect(screen.thread).toHaveLength(3);
    expect(rowText(screen.dock[0] as never)).toContain("┌ Run this command?");
    expect(screen.dock.map((row) => rowText(row)).join("\n")).toContain("line 11");
    expect(rowText(screen.thread[screen.thread.length - 1] as never)).toContain("line 40");
  });

  it("a card that fits the half-screen cap leaves the Thread its 12 rows", () => {
    const small = approval();
    const screen = composeScreen(input({ view: viewWith({ asks: [small], blocks: 40 }), dock: { ...card, ask: small } }));
    expect(screenRows(screen)).toHaveLength(24);
    expect(screen.thread.length).toBeGreaterThanOrEqual(12);
  });

  it("a note or a confirm stage of the tallest card keeps the Thread its 12 rows", () => {
    for (const stage of ["note", "confirm"] as const) {
      const screen = composeScreen(input({ dock: { ...card, stage, pending: "reject" } }));
      expect(screen.thread.length).toBeGreaterThanOrEqual(12);
    }
  });

  it("also with queued messages and a composer of three rows", () => {
    const screen = composeScreen(input({ dock: card, queued: ["a", "b", "c"], composerRows: 3 }));
    expect(screenRows(screen)).toHaveLength(22);
    expect(screen.thread).toHaveLength(3);
    expect(screen.dock.map((row) => rowText(row)).join("\n")).toContain("▸ 1 Yes, once");
  });

  it("the frame keeps its height at every size and in every stage", () => {
    for (const [width, height] of [[80, 24], [120, 40], [160, 50], [40, 10]] as const) {
      for (const stage of ["choose", "note", "confirm"] as const) {
        const screen = composeScreen(input({ width, height, dock: { ...card, stage, pending: "reject" } }));
        expect(screenRows(screen)).toHaveLength(height);
      }
    }
  });

  it("the row takes one row, and the footer names Ctrl+G", () => {
    const screen = composeScreen(input({ dock: { ...card, mode: "row" } }));
    expect(screen.dock.map((row) => rowText(row))).toEqual([" ? approval waiting — ^G to answer"]);
    expect(rowText(screen.footer[0] as never)).toContain("^G answer");
    expect(screenRows(screen)).toHaveLength(24);
  });

  it("the footer names the keys of the stage", () => {
    expect(rowText(composeScreen(input({ dock: card })).footer[0] as never)).toContain("1-3 or ↑↓ enter");
    expect(rowText(composeScreen(input({ dock: { ...card, stage: "note" } })).footer[0] as never)).toContain("enter send · esc back");
  });

  it("without a face the core's own dock is drawn, as before this lane", () => {
    const screen = composeScreen(input({}));
    expect(screenRows(screen)).toHaveLength(24);
    expect(rowText(screen.dock[0] as never)).toContain("┌ Run this command?");
  });
});
