/** The idle screen takes its recent sessions through `ScreenInput.recent`
 * (the one wire of lane UX-S5 that is in place with the seam). */

import { describe, expect, it } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { initialNav } from "../../src/shell2/state/nav";
import { type ScreenInput, composeScreen, threadUi } from "../../src/shell2/state/screen";
import { HOUR, Log, T0 } from "./helpers";

function input(over: Partial<ScreenInput> = {}): ScreenInput {
  return { view: new Log("here", { title: "" }).view(), width: 80, height: 24, now: T0, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [], ...over };
}

describe("ScreenInput.recent", () => {
  it("is drawn on the idle screen, inside the frame's height", () => {
    const recent = [{ title: "fit residuals", state: "done" as const, detail: "5 turns", at: T0 - 2 * HOUR }];
    const screen = composeScreen(input({ recent }));
    const thread = screen.thread.map(rowText);
    const at = thread.findIndex((text) => text.trim() === "Recent in example");
    expect(at).toBeGreaterThan(0);
    expect(thread[at + 1]).toMatch(/✓ fit residuals\s+5 turns\s+2h ago$/u);
    const rows = Object.values(screen).reduce((sum, region) => sum + region.length, 0);
    expect(rows).toBe(24);
  });

  it("without it the idle screen has no Recent block", () => {
    expect(threadUi(input()).recent).toBeUndefined();
    expect(composeScreen(input()).thread.map(rowText).some((text) => text.includes("Recent"))).toBe(false);
  });

  it("is not drawn once the session has a turn", () => {
    const view = new Log("here").turn("t1", T0).view();
    const recent = [{ title: "fit residuals", state: "done" as const, detail: "5 turns" }];
    expect(composeScreen(input({ view, recent })).thread.map(rowText).some((text) => text.includes("Recent in"))).toBe(false);
  });
});
