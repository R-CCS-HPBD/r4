/**
 * Copy what the mouse selected (shell2, lane L4 2026-12-04, plan M2).
 *
 * The logic of the classic shell's `wireSelectionCopy`
 * (`src/keymap/index.ts`): on mouse-up OpenTUI's `finishSelection()` emits
 * `selection` once per finished drag, and the text is copied at once, with
 * no key press, because macOS terminals never hand Command+C to the app and
 * Ctrl+C is the composer's. A copy, not a move: the classic keymap is not
 * imported (it carries the classic stores), and it is not changed.
 *
 * Shell2 has no terminal pane, so the text is OpenTUI's own
 * (`getSelectedText`); the classic wrap-aware PTY copy has no place here.
 */

import { CliRenderEvents } from "@opentui/core";

/** What this module reads of a selection (`Selection` of @opentui/core). */
export interface SelectionLike {
  readonly isDragging: boolean;
  getSelectedText(): string;
}

/** What this module needs of the renderer (`CliRenderer`). */
export interface SelectionRenderer {
  on(event: string, listener: (selection: SelectionLike | null) => void): unknown;
  off(event: string, listener: (selection: SelectionLike | null) => void): unknown;
  getSelection(): SelectionLike | null;
  clearSelection(): void;
}

/** The text a finished selection copies; "" for none, a drag still going,
 * or a selection of blanks. */
export function selectionText(selection: SelectionLike | null): string {
  if (!selection || selection.isDragging) return "";
  return selection.getSelectedText().trim();
}

/** `copied 12 chars`: the toast after a copy (characters, not bytes). */
export function copiedToast(text: string): string {
  return `copied ${[...text].length} chars`;
}

/** Copy the selection on screen now (Ctrl+Y); false when there is none. */
export function copySelection(renderer: SelectionRenderer, copy: (text: string) => void): boolean {
  const text = selectionText(renderer.getSelection());
  if (text === "") return false;
  renderer.clearSelection();
  copy(text);
  return true;
}

/** Copy each finished drag. Returns the unsubscribe. */
export function wireSelectionCopy(renderer: SelectionRenderer, copy: (text: string) => void): () => void {
  const listener = (selection: SelectionLike | null): void => {
    const text = selectionText(selection);
    if (text === "") return;
    renderer.clearSelection();
    copy(text);
  };
  renderer.on(CliRenderEvents.SELECTION, listener);
  return () => void renderer.off(CliRenderEvents.SELECTION, listener);
}
