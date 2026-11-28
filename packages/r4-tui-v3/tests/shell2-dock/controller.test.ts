/**
 * `DockController.key` on a card whose Ask closed after the last sync
 * (review of lane UX-S3): the key is the card's, never the composer's.
 */

import { describe, expect, it } from "bun:test";
import { DockController } from "../../src/shell2/state/dock";
import { approval, viewWith } from "./helpers";

const NO_PORTS = {
  answerApproval: () => undefined,
  answerQuestion: () => undefined,
  submit: () => undefined,
  toast: () => undefined,
};

function focusedController(): DockController {
  const dock = new DockController(NO_PORTS);
  dock.sync(viewWith({ asks: [approval()] }), { typing: false });
  return dock;
}

describe("DockController.key after the focused Ask closed", () => {
  it("uses Enter up and gives the keys back", () => {
    const dock = focusedController();
    expect(dock.hasFocus()).toBe(true);
    expect(dock.key(viewWith(), "enter")).toBe(true);
    expect(dock.hasFocus()).toBe(false);
  });

  it("leaves a shell chord to the shell", () => {
    const dock = focusedController();
    expect(dock.key(viewWith(), "ctrl+c")).toBe(false);
    expect(dock.hasFocus()).toBe(false);
  });

  it("does not use a key when nothing has the focus", () => {
    const dock = new DockController(NO_PORTS);
    expect(dock.key(viewWith({ asks: [approval()] }), "enter")).toBe(false);
  });
});
