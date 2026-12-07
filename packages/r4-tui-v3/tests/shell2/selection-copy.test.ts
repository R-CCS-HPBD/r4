/** Lane L4 2026-12-04, plan M2: the mouse copy of shell2 (`src/lib/selection-copy.ts`),
 * the logic of the classic `wireSelectionCopy` with a fake renderer. */

import { describe, expect, it } from "bun:test";
import { CliRenderEvents } from "@opentui/core";
import {
  type SelectionLike,
  type SelectionRenderer,
  copiedToast,
  copySelection,
  selectionText,
  wireSelectionCopy,
} from "../../src/lib/selection-copy";

function selection(text: string, isDragging = false): SelectionLike {
  return { isDragging, getSelectedText: () => text };
}

class FakeRenderer implements SelectionRenderer {
  listeners = new Map<string, Array<(selection: SelectionLike | null) => void>>();
  current: SelectionLike | null = null;
  cleared = 0;
  on(event: string, listener: (selection: SelectionLike | null) => void): void {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
  }
  off(event: string, listener: (selection: SelectionLike | null) => void): void {
    this.listeners.set(event, (this.listeners.get(event) ?? []).filter((one) => one !== listener));
  }
  emit(value: SelectionLike | null): void {
    for (const listener of this.listeners.get(CliRenderEvents.SELECTION) ?? []) listener(value);
  }
  getSelection(): SelectionLike | null {
    return this.current;
  }
  clearSelection(): void {
    this.cleared += 1;
    this.current = null;
  }
}

describe("selectionText", () => {
  it("is the trimmed text of a finished selection; nothing while dragging or blank", () => {
    expect(selectionText(selection("  hello there \n"))).toBe("hello there");
    expect(selectionText(selection("hello", true))).toBe("");
    expect(selectionText(selection("   "))).toBe("");
    expect(selectionText(null)).toBe("");
  });

  it("the toast counts characters, not bytes", () => {
    expect(copiedToast("héllo")).toBe("copied 5 chars");
  });
});

describe("wireSelectionCopy", () => {
  it("a finished drag is copied at once and the selection cleared", () => {
    const renderer = new FakeRenderer();
    const copied: string[] = [];
    const stop = wireSelectionCopy(renderer, (text) => copied.push(text));
    renderer.emit(selection("FIXTURE", true));
    expect(copied).toEqual([]);
    renderer.emit(selection(" FIXTURE-REPLY "));
    expect(copied).toEqual(["FIXTURE-REPLY"]);
    expect(renderer.cleared).toBe(1);
    renderer.emit(null);
    expect(copied).toHaveLength(1);
    stop();
    renderer.emit(selection("after"));
    expect(copied).toHaveLength(1);
  });
});

describe("copySelection (Ctrl+Y)", () => {
  it("copies the selection on screen; false when there is none", () => {
    const renderer = new FakeRenderer();
    const copied: string[] = [];
    expect(copySelection(renderer, (text) => copied.push(text))).toBe(false);
    renderer.current = selection("abc");
    expect(copySelection(renderer, (text) => copied.push(text))).toBe(true);
    expect(copied).toEqual(["abc"]);
    expect(renderer.current).toBeNull();
  });
});
