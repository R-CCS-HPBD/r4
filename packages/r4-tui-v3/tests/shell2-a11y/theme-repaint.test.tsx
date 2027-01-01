/**
 * `/theme` repaints what is on screen (audit C-7, 2026-12-25). The rows, the
 * frame and the composer read the palette singleton once, so a switch showed
 * only on rows that changed afterwards. The classic shell remounts its tree;
 * here the tree stays, and so does the draft.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { Shell2App } from "../../src/shell2/app";
import { setActiveA11y } from "../../src/shell2/settings";
import { applyTheme, currentThemeName, listThemes } from "../../src/themes";
import { FakeBridge, initResult } from "../shell2/helpers";

const before = currentThemeName();
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => {
  applyTheme(before, { persist: false });
  setActiveA11y();
});

describe("/theme on a mounted shell", () => {
  it("changes the colours on screen at once and keeps the draft", async () => {
    const bridge = new FakeBridge();
    bridge.initResult = initResult();
    const setup = await testRender(() => <Shell2App bridge={bridge} onQuit={() => undefined} />, { width: 100, height: 24, exitOnCtrlC: false });
    const colours = async (): Promise<string[]> => {
      await pause(40);
      await setup.renderOnce();
      const seen = new Set<string>();
      for (const line of setup.captureSpans().lines) for (const span of line.spans) seen.add(`${span.fg.toString()} on ${span.bg.toString()}`);
      return [...seen].sort();
    };
    await colours();
    await setup.mockInput.typeText("a draft");
    const old = await colours();
    const other = listThemes().find((theme) => theme.name !== before && theme.colors.bg !== listThemes().find((one) => one.name === before)?.colors.bg);
    expect(other).toBeDefined();
    applyTheme(other?.name ?? "", { persist: false });
    const now = await colours();
    // No colour pair of the old theme is left anywhere on the frame.
    expect(now.filter((pair) => old.includes(pair))).toEqual([]);
    expect(setup.captureCharFrame()).toContain("› a draft");
    setup.renderer.destroy();
  });
});
