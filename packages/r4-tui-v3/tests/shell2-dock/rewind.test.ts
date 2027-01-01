/**
 * The rewind card (gap C5): `DockController.openRewind(view)` lists the
 * session's prompts newest first; a pick calls `rewindTo` and puts the
 * prompt back with `setDraft`; Esc closes it without a call.
 */

import { describe, expect, it } from "bun:test";
import { makeCtx, rowText } from "../../../r4-console-core/src/render/index";
import { NONE_SELECTED, REWIND_ID, REWIND_MAX, REWIND_NONE, REWIND_PICK, REWIND_UNSUPPORTED, dockFaceRows, dockFooterKeys, rewindAsk } from "../../src/shell2/dock";
import { DockController } from "../../src/shell2/state/dock";
import { SID, viewWith } from "./helpers";

function rig(withRewind = true) {
  const calls: string[] = [];
  const toasts: string[] = [];
  const ports = {
    answerApproval: () => undefined,
    answerQuestion: () => undefined,
    submit: () => undefined,
    toast: (text: string) => void toasts.push(text),
    setDraft: (text: string) => void calls.push(`draft ${text}`),
    ...(withRewind
      ? {
          rewindTo: async (turnId: string) => {
            calls.push(`rewind ${turnId}`);
            return "fit the residuals";
          },
        }
      : {}),
  };
  return { dock: new DockController(ports), calls, toasts };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("rewindAsk", () => {
  it("lists the newest prompts first, at most REWIND_MAX", () => {
    const turns = Array.from({ length: 12 }, (_unused, index) => ({ id: `t${index}`, text: `prompt ${index}\nmore` }));
    const ask = rewindAsk(turns, SID, 0);
    expect(ask?.id).toBe(REWIND_ID);
    expect(ask?.options.length).toBe(REWIND_MAX);
    expect(ask?.options[0]).toEqual({ id: "t11", label: "prompt 11 more" });
    expect(ask?.allowNote).toBe(false);
  });

  it("is undefined with no prompt", () => {
    expect(rewindAsk([], SID, 0)).toBeUndefined();
  });
});

describe("DockController.openRewind", () => {
  it("shows a card of the prompts that takes the keys", () => {
    const { dock } = rig();
    const view = viewWith();
    expect(dock.openRewind(view)).toBe(true);
    expect(dock.hasFocus()).toBe(true);
    const face = dock.face(view);
    expect(face.mode).toBe("card");
    expect(face.ask?.options.map((option) => option.label)).toEqual(["fit the residuals"]);
  });

  it("picks nothing by itself: the first Enter rewinds nothing and says how to choose", async () => {
    const { dock, calls, toasts } = rig();
    const view = viewWith();
    dock.openRewind(view);
    expect(dock.face(view).selected).toBe(NONE_SELECTED);
    expect(dock.key(view, "enter")).toBe(true);
    await settle();
    expect(calls).toEqual([]);
    expect(toasts).toEqual([REWIND_PICK]);
    expect(dock.hasFocus()).toBe(true);
  });

  it("a typed character closes the card and starts the draft", () => {
    for (const [chord, text] of [["w", "w"], ["/", "/"], ["space", " "], ["7", "7"]] as const) {
      const { dock, calls } = rig();
      const view = viewWith();
      dock.openRewind(view);
      expect(dock.key(view, chord)).toBe(true);
      expect(dock.hasFocus()).toBe(false);
      expect(calls).toEqual([`draft ${text}`]);
    }
  });

  it("draws no marked prompt, no note hint, and the keys that work", () => {
    const { dock } = rig();
    const view = viewWith();
    dock.openRewind(view);
    const rows = (): string => dockFaceRows(dock.face(view), makeCtx(view, 80, {}), 12).map(rowText).join("\n");
    expect(rows()).toContain("┌ Rewind to which prompt? ─");
    expect(rows()).toContain("prompt comes back to the composer.");
    expect(rows()).not.toContain("▸");
    expect(rows()).not.toContain("adds a note");
    expect(dockFooterKeys(dock.face(view))).toEqual(["1 or ↑↓ enter", "esc close"]);
    dock.key(view, "down");
    expect(rows()).toContain("▸ 1 fit the residuals");
  });

  it("an arrow, then Enter rewinds to the prompt and puts it back in the composer", async () => {
    const { dock, calls } = rig();
    const view = viewWith();
    dock.openRewind(view);
    dock.key(view, "down");
    expect(dock.key(view, "enter")).toBe(true);
    expect(dock.hasFocus()).toBe(false);
    await settle();
    expect(calls).toEqual(["rewind t1", "draft fit the residuals"]);
    expect(dock.face(view).mode).toBe("none");
  });

  it("Esc closes the card and sends nothing", () => {
    const { dock, calls } = rig();
    const view = viewWith();
    dock.openRewind(view);
    expect(dock.key(view, "escape")).toBe(true);
    expect(dock.hasFocus()).toBe(false);
    expect(calls).toEqual([]);
  });

  it("stays open while the view syncs", () => {
    const { dock } = rig();
    const view = viewWith();
    dock.openRewind(view);
    dock.sync(view, { typing: false });
    expect(dock.hasFocus()).toBe(true);
  });

  it("toasts when the shell cannot rewind", () => {
    const { dock, toasts } = rig(false);
    expect(dock.openRewind(viewWith())).toBe(false);
    expect(toasts).toEqual([REWIND_UNSUPPORTED]);
  });

  it("toasts a failed rewind and leaves the draft alone", async () => {
    const toasts: string[] = [];
    const drafts: string[] = [];
    const dock = new DockController({
      answerApproval: () => undefined,
      answerQuestion: () => undefined,
      submit: () => undefined,
      toast: (text) => void toasts.push(text),
      setDraft: (text) => void drafts.push(text),
      rewindTo: () => Promise.reject(new Error("busy")),
    });
    const view = viewWith();
    dock.openRewind(view);
    dock.key(view, "1");
    expect(toasts).toEqual([]);
    dock.key(view, "enter");
    await settle();
    expect(toasts).toEqual(["rewind failed: busy"]);
    expect(drafts).toEqual([]);
  });

  it("refuses with no prompt", () => {
    const { dock, toasts } = rig();
    const full = viewWith();
    const view = { ...full, turns: { byId: {}, order: [] } } as typeof full;
    expect(dock.openRewind(view)).toBe(false);
    expect(toasts).toEqual([REWIND_NONE]);
  });
});
