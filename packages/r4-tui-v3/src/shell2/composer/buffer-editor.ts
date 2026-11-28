/**
 * An `EditorPort` on a plain string and a caret: the text surface of the
 * headless harness and of the model's unit tests. It applies the editing
 * keys the model leaves alone (typing, Backspace, the arrows, Home, End).
 */

import { chordOf } from "./keys";
import type { ComposerKey, EditorPort } from "./types";

export interface BufferEditor extends EditorPort {
  /** String index of the caret. */
  caret(): number;
  /** Apply one editing key; false when the buffer has no use for it. */
  key(key: ComposerKey): boolean;
}

function lineStart(text: string, at: number): number {
  return text.lastIndexOf("\n", at - 1) + 1;
}

function lineEnd(text: string, at: number): number {
  const end = text.indexOf("\n", at);
  return end === -1 ? text.length : end;
}

export function createBufferEditor(initial = ""): BufferEditor {
  let text = initial;
  let caret = initial.length;

  const insert = (piece: string) => {
    text = text.slice(0, caret) + piece + text.slice(caret);
    caret += piece.length;
  };

  const remove = (from: number, to: number) => {
    if (from < 0 || to > text.length) return;
    text = text.slice(0, from) + text.slice(to);
    caret = from;
  };

  /** Up or Down: the same column on the neighbouring line. */
  const vertical = (direction: -1 | 1) => {
    const start = lineStart(text, caret);
    const column = caret - start;
    const target = direction === -1 ? start - 1 : lineEnd(text, caret) + 1;
    if (target < 0 || target > text.length) return;
    const targetStart = lineStart(text, target);
    caret = Math.min(targetStart + column, lineEnd(text, targetStart));
  };

  const moves: Record<string, () => void> = {
    backspace: () => remove(caret - 1, caret),
    delete: () => remove(caret, caret + 1),
    left: () => {
      caret = Math.max(0, caret - 1);
    },
    right: () => {
      caret = Math.min(text.length, caret + 1);
    },
    home: () => {
      caret = lineStart(text, caret);
    },
    end: () => {
      caret = lineEnd(text, caret);
    },
    up: () => vertical(-1),
    down: () => vertical(1),
    space: () => insert(" "),
  };

  return {
    text: () => text,
    caret: () => caret,
    setText(next, at) {
      text = next;
      caret = at === undefined ? next.length : Math.max(0, Math.min(next.length, at));
    },
    insert,
    key(event) {
      const chord = chordOf(event);
      if ([...chord].length === 1) {
        insert(chord);
        return true;
      }
      const move = Object.hasOwn(moves, chord) ? moves[chord] : undefined;
      if (!move) return false;
      move();
      return true;
    },
  };
}
