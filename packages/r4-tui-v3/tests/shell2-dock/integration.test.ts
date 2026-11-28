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

  it("approve always: arrows and Enter", async () => {
    const play = await rig();
    askApproval(play.bridge);
    play.dock.sync(play.runtime.view(), IDLE);
    press(play, ["down", "enter"]);
    expect(play.bridge.sent).toEqual([{ approval_response: { id: "7", decision: "always" } }]);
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
    press(play, ["y"]);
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

describe("composeScreen with the dock's face", () => {
  const tall = approval({ preview: Array.from({ length: 30 }, (_unused, index) => `line ${index + 1}`).join("\n") });

  function input(fields: Partial<ScreenInput>): ScreenInput {
    return { view: viewWith({ asks: [tall], blocks: 40 }), width: 80, height: 24, now: T0 + 14_000, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [], ...fields };
  }

  const card = { mode: "card", ask: tall, stage: "choose", selected: 0, note: "", more: 0 } as const;

  it("the Thread keeps at least 12 rows at 80x24 under the tallest card", () => {
    const screen = composeScreen(input({ dock: card }));
    expect(screenRows(screen)).toHaveLength(24);
    expect(screen.thread.length).toBeGreaterThanOrEqual(12);
    expect(screen.dock.length).toBeGreaterThan(3);
    expect(rowText(screen.dock[0] as never)).toContain("┌ Run this command?");
    expect(rowText(screen.thread[screen.thread.length - 1] as never)).toContain("line 40");
  });

  it("also with queued messages and a composer of three rows", () => {
    const screen = composeScreen(input({ dock: card, queued: ["a", "b", "c"], composerRows: 3 }));
    expect(screenRows(screen)).toHaveLength(22);
    expect(screen.thread.length).toBeGreaterThanOrEqual(11);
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
