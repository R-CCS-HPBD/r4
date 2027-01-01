/**
 * UX review 2026-12-30, tui-classic-rubric-28: on a short terminal the rows
 * go to the conversation and to cards that need an answer.
 *
 * On the base, at 80x24 five rows showed the reply: the rest was the "Chat
 * with R4" title, blank padding rows, a blank row between every part, a
 * "Thought:" row and a timing row that both stayed after the turn, the hint
 * row, a three-row message box and the status bar; the placeholder changed
 * on its own every six seconds.
 */
import { describe, expect, it } from "bun:test";
import { setScopedField, setWorkspace } from "../src/stores";
import { SHORT_TERMINAL_ROWS, chatChrome, chromeRowsSaved, thoughtVisible } from "../src/lib/chat-chrome";
import { IDLE_PLACEHOLDER } from "../src/lib/placeholder-rotation";
import { installStabHarness, mountApp, settle } from "./helpers/stab-focus-harness";

installStabHarness();

const THOUGHT = { text: "weighing-fixture-hypotheses", open: false, expanded: false, startedAtMs: null, elapsedMs: 300 };

function rowIndex(frame: string, text: string): number {
  return frame.split("\n").findIndex((row) => row.includes(text));
}

describe("the chat column's fixed rows", () => {
  it("a short terminal has no title, padding or blank rows and a one-row message box", () => {
    expect(chatChrome(24)).toEqual({ title: false, padY: 0, gap: 0, composerRows: 1, timing: false });
    expect(chatChrome(SHORT_TERMINAL_ROWS)).toEqual({ title: true, padY: 1, gap: 1, composerRows: 3, timing: true });
    expect(chatChrome(24, true).timing).toBe(true);
    expect(chromeRowsSaved(24)).toBeGreaterThan(0);
    expect(chromeRowsSaved(40)).toBe(0);
  });

  it("the thought row shows while the model thinks, and leaves after the turn", () => {
    const idle = { running: false, cardWaiting: false, verbose: false };
    expect(thoughtVisible({ ...THOUGHT, open: true }, { ...idle, running: true })).toBe(true);
    expect(thoughtVisible(THOUGHT, { ...idle, running: true })).toBe(true);
    expect(thoughtVisible(THOUGHT, idle)).toBe(false);
    // Alt+T (expanded) and Ctrl+O (details) bring it back.
    expect(thoughtVisible({ ...THOUGHT, expanded: true }, idle)).toBe(true);
    expect(thoughtVisible(THOUGHT, { ...idle, verbose: true })).toBe(true);
    // A waiting card takes its rows.
    expect(thoughtVisible({ ...THOUGHT, open: true }, { running: true, cardWaiting: true, verbose: false })).toBe(false);
    expect(thoughtVisible({ text: "", open: false, expanded: true }, idle)).toBe(false);
  });
});

describe("80x24 after a turn", () => {
  it("20 of the 24 rows are the conversation's", async () => {
    const setup = await mountApp(80, 24);
    setScopedField("thinking", THOUGHT);
    setWorkspace("lastTurnTtftMs", 305 as never);
    await settle(setup);
    const frame = setup.captureCharFrame();
    const rows = frame.split("\n");
    expect(frame).not.toContain("Chat with R4");
    expect(frame).not.toContain("Thought:");
    expect(frame).not.toContain("first words after");
    // Tab strip, 20 rows of conversation, hint row, message box, status bar.
    expect(rowIndex(frame, "F12 help")).toBe(21);
    expect(rowIndex(frame, IDLE_PLACEHOLDER.slice(0, 11))).toBe(22);
    expect(rows[23]?.trim().length).toBeGreaterThan(0);
    setup.renderer.destroy();
  });

  it("the thought row is there while the model thinks", async () => {
    const setup = await mountApp(80, 24);
    setScopedField("thinking", { ...THOUGHT, open: true });
    setScopedField("chatStreaming", true);
    await settle(setup);
    expect(setup.captureCharFrame()).toContain("Thought: weighing-fixture-hypotheses");
    setScopedField("chatStreaming", false);
    setup.renderer.destroy();
  });

  it("the placeholder is one line, with no timer behind it", async () => {
    const realSetInterval = globalThis.setInterval;
    const periods: number[] = [];
    globalThis.setInterval = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
      periods.push(Number(ms));
      return realSetInterval(fn, ms, ...rest);
    }) as typeof setInterval;
    try {
      const setup = await mountApp(80, 24);
      expect(setup.captureCharFrame().split("\n")[22]).toContain("Message R4…");
      // The rotation ran on a six-second interval of the chat panel.
      expect(periods).not.toContain(6_000);
      setup.renderer.destroy();
    } finally {
      globalThis.setInterval = realSetInterval;
    }
  });
});

describe("a roomy terminal keeps its layout", () => {
  it("100x40: title, three-row message box, timing row", async () => {
    const setup = await mountApp(100, 40);
    setWorkspace("lastTurnTtftMs", 305 as never);
    await settle(setup);
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Chat with R4");
    expect(frame).toContain("first words after");
    // Message box: three rows above the blank padding row and the status bar.
    expect(rowIndex(frame, "Message R4…")).toBe(40 - 5);
    setup.renderer.destroy();
  });
});
