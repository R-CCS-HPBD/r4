/**
 * `EditorPort` on OpenTUI's textarea: the console's text surface. The
 * textarea owns the caret, wide characters, wrapping and growth; the
 * composer model only reads the text and replaces or inserts it.
 */

import type { EditorPort } from "./types";

/** The part of `TextareaRenderable` the port uses. */
export interface TextareaLike {
  readonly plainText: string;
  setText(text: string): void;
  insertText(text: string): void;
  gotoBufferEnd(): unknown;
  /** `col` is in display columns (a CJK glyph is two). */
  setCursor(row: number, col: number): void;
}

/** Row and display column of string index `caret` in `text`. */
export function caretCell(text: string, caret: number): { row: number; col: number } {
  const head = text.slice(0, Math.max(0, caret));
  const lineAt = head.lastIndexOf("\n") + 1;
  return { row: head.split("\n").length - 1, col: Bun.stringWidth(head.slice(lineAt)) };
}

/** The port reads the textarea through `current` on every call: the
 * renderable is replaced when the composer remounts. */
export function textareaEditor(current: () => TextareaLike | undefined): EditorPort {
  return {
    text: () => current()?.plainText ?? "",
    setText(text, caret) {
      const input = current();
      if (!input) return;
      input.setText(text);
      if (caret === undefined) {
        input.gotoBufferEnd();
        return;
      }
      const cell = caretCell(text, caret);
      input.setCursor(cell.row, cell.col);
    },
    insert(text) {
      current()?.insertText(text);
    },
  };
}
