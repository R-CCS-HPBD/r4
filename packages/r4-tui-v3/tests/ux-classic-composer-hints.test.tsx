/**
 * UX review 2026-12-30: the key-hint row above the message box
 * (tui-classic-rubric-09, -10; decision D8).
 *
 * On the base the row was one fixed string cut at the right edge: at 80x24
 * it ended "Ctrl+S stash · Esc Esc rewind ·" and "F12 help" was lost; while
 * a reply streamed it said "Esc Esc rewind" above a message box that said
 * "press Esc Esc to stop"; the rewind menu had no word on what it discards.
 */
import { describe, expect, it } from "bun:test";
import { actions, setScopedField, setWorkspace } from "../src/stores";
import { tightCardFit } from "../src/lib/approval-fit";
import { HELP_HINT, composerHintLine, composerHintParts, type ComposerHintState } from "../src/lib/composer-hints";
import { REWIND_EFFECT, REWIND_KEYS, rewindFootRows, rewindRowCols } from "../src/components/rewind-overlay";
import { installStabHarness, mountApp, settle } from "./helpers/stab-focus-harness";

installStabHarness();

const KEYS = { newlineKeys: "Alt+Enter/Ctrl+J", stopKeys: "Esc Esc" };
const CARD_OPTIONS = ["once", "always", "reject"] as const;
const STATES: ComposerHintState[] = ["idle", "draft", "streaming", "card", "shell"];

function hintRow(frame: string): string {
  return frame.split("\n").find((row) => row.includes(HELP_HINT)) ?? "";
}

describe("the hint row's words", () => {
  it("the way to help comes first in every state", () => {
    for (const state of STATES) expect(composerHintParts({ state, ...KEYS })[0]).toBe("F12 help");
  });

  it("Esc has one meaning per state", () => {
    const line = (state: ComposerHintState) => composerHintParts({ state, ...KEYS }).join(" · ");
    expect(line("idle")).toContain("Esc Esc rewind");
    expect(line("streaming")).toContain("Esc Esc stop");
    expect(line("streaming")).not.toContain("rewind");
    expect(line("draft")).toContain("Esc clear");
    expect(line("draft")).not.toContain("rewind");
    // A waiting card names its own keys: the row gives Esc no second meaning.
    expect(line("card")).not.toContain("Esc");
  });

  it("only whole parts are shown, and help at every width", () => {
    for (const state of STATES) {
      const parts = composerHintParts({ state, ...KEYS });
      for (const width of [8, 20, 26, 40, 56, 76, 116, 200]) {
        const line = composerHintLine(parts, width);
        expect(line.startsWith("F12 help")).toBe(true);
        expect(line.length).toBeLessThanOrEqual(Math.max(width, HELP_HINT.length));
        for (const shown of line.split(" · ")) expect(parts).toContain(shown);
      }
    }
  });

  it("a multiline draft is counted on the same row, with help", () => {
    const parts = composerHintParts({ state: "draft", ...KEYS, draftLines: 3 });
    expect(parts.slice(0, 3)).toEqual(["F12 help", "3-line draft", "Enter sends all"]);
    expect(parts).toContain("Alt+Enter/Ctrl+J adds a line");
    expect(parts).toContain("Ctrl+E editor");
  });

  it("a part that does not fit is skipped, a later shorter one is kept", () => {
    expect(composerHintLine(["F12 help", "a very long part that cannot fit", "short"], 20)).toBe("F12 help · short");
  });
});

describe("the hint row on screen", () => {
  for (const [width, height] of [[80, 24], [60, 20], [120, 40], [40, 12]] as const) {
    it(`${width}x${height}: "F12 help" is on screen, and the row is not cut`, async () => {
      const setup = await mountApp(width, height);
      const row = hintRow(setup.captureCharFrame());
      expect(row).toContain("F12 help");
      expect(row.trimEnd().endsWith("·")).toBe(false);
      setup.renderer.destroy();
    });
  }

  it("120x40 with a pane docked: the row still names help", async () => {
    const setup = await mountApp(120, 40);
    actions.openPane("infrastructure");
    await settle(setup);
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Infrastructure");
    const row = hintRow(frame);
    expect(row).toContain("F12 help");
    // The chat column's row ends before the pane: no part cut by its edge.
    expect(row).not.toMatch(/Esc Esc\s*[┃|]/);
    setup.renderer.destroy();
  });

  it("while a reply streams: stop, not rewind, and the message box does not repeat it", async () => {
    const setup = await mountApp(100, 30);
    setScopedField("chatStreaming", true);
    await settle(setup);
    const frame = setup.captureCharFrame();
    expect(hintRow(frame)).toContain("Esc Esc stop");
    expect(frame).not.toContain("rewind");
    expect(frame).not.toContain("press Esc Esc to stop");
    setScopedField("chatStreaming", false);
    setup.renderer.destroy();
  });

  it("with a draft: Enter sends, Esc clears", async () => {
    const setup = await mountApp(100, 30);
    await setup.mockInput.typeText("hello");
    await settle(setup);
    const row = hintRow(setup.captureCharFrame());
    expect(row).toContain("Enter send");
    expect(row).toContain("Esc clear");
    expect(row).not.toContain("rewind");
    setup.renderer.destroy();
  });

  // 60x20: the first sentence was cut after "returns to the" (review of
  // slice 6); 40x12: the menu spans the terminal and the list gives way.
  for (const [width, height] of [[80, 24], [60, 20], [40, 12]] as const) {
    it(`${width}x${height}: the rewind menu says what a rewind does before Enter, whole`, async () => {
      const setup = await mountApp(width, height);
      setWorkspace("chatMessages", [
        { id: "u1", role: "user", content: "first question", timestamp: new Date().toISOString() },
        { id: "a1", role: "assistant", content: "an answer", timestamp: new Date().toISOString() },
      ]);
      actions.openRewindMenu();
      await settle(setup);
      const frame = setup.captureCharFrame();
      expect(frame).toContain("Rewind to an earlier prompt");
      expect(frame).toContain("first question");
      const foot = rewindFootRows(width);
      expect(foot.join(" ")).toBe([...REWIND_EFFECT, REWIND_KEYS].join(" "));
      for (const row of foot) {
        expect(row.length).toBeLessThanOrEqual(rewindRowCols(width));
        expect(frame).toContain(row);
      }
      actions.closeRewindMenu();
      setup.renderer.destroy();
    });
  }

  // Review of slice 6 (rubric-10): a tight card hid the hint row above
  // blank rows of its own, so "F12 help" was not on screen at 80x14 / 80x12.
  for (const height of [14, 12]) {
    it(`80x${height}: a tight approval card with rows to spare keeps "F12 help" under it`, async () => {
      const setup = await mountApp(80, height);
      setWorkspace("toolApproval", { id: "t1", tool: "shell_exec", description: "Run shell command: echo probe", options: [...CARD_OPTIONS] });
      await settle(setup);
      const frame = setup.captureCharFrame();
      expect(frame).toContain("echo probe");
      expect(hintRow(frame)).toContain("F12 help · answer the card above");
      // Every answer key is still named on the card.
      expect(frame).toMatch(/\[y\] Allow once|y\/Enter once/);
      setWorkspace("toolApproval", null);
      setup.renderer.destroy();
    });
  }

  // Review round 2: a command that scrolls anyway hid the hint row to show
  // one more of its 18 lines, so "F12 help" was off screen at 80x14.
  for (const height of [14, 12]) {
    it(`80x${height}: a tight card whose command scrolls keeps "F12 help" under it`, async () => {
      const setup = await mountApp(80, height);
      const long = Array.from({ length: 18 }, (_, i) => `echo long-cmd-line-${i + 1}`).join("\n");
      setWorkspace("toolApproval", { id: "t2", tool: "shell_exec", description: `Run shell command: ${long}`, options: [...CARD_OPTIONS] });
      await settle(setup);
      const frame = setup.captureCharFrame();
      expect(frame).toContain("long-cmd-line-1");
      expect(frame).toContain("long-cmd-line-4");
      expect(hintRow(frame)).toContain("F12 help · answer the card above");
      expect(frame).toContain("r/Esc");
      expect(frame).toMatch(/PgDn/);
      setWorkspace("toolApproval", null);
      setup.renderer.destroy();
    });
  }

  it("the hint row yields only when its row lets a command be read whole", () => {
    // 80x14, four option rows: five rows for the command beside them.
    expect(tightCardFit(14, 4, 0, 5)).toEqual({ rowsShown: true, hintRow: false, previewRows: 5 });
    expect(tightCardFit(14, 4, 0, 4)).toEqual({ rowsShown: true, hintRow: true, previewRows: 4 });
    expect(tightCardFit(14, 4, 0, 18)).toEqual({ rowsShown: true, hintRow: true, previewRows: 4 });
    // A one-line command takes one row at every height; the rest is the conversation's.
    for (const rows of [10, 12, 14, 18, 24]) {
      const fit = tightCardFit(rows, 4, 0, 1);
      expect(fit.previewRows).toBe(1);
      expect(fit.hintRow).toBe(true);
      expect(fit.rowsShown).toBe(rows >= 11);
    }
  });
});
