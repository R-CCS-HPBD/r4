/**
 * Is the user typing right now? An Ask card takes the keyboard focus when
 * it appears, but never from someone who is in the middle of typing: their
 * next keys would land on the card (UX review 2026-12-30,
 * web-next-rubric-08, decision D1).
 */

import { useCallback, useEffect, useRef } from "react";

/** A key this recent means the user is still typing. */
export const TYPING_MS = 600;

/** True when `element` is a text field that holds text: a textarea, an
 * input or an editable element whose text is not empty. */
export function holdsText(element: Element | null): boolean {
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) return element.value !== "";
  if (element instanceof HTMLElement && element.isContentEditable) return (element.textContent ?? "") !== "";
  return false;
}

/** True when `target` is somewhere text is typed: a textarea, an input or
 * an editable element, outside an Ask card (the card's own note field is
 * part of answering it). */
export function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement) || target.closest(".r4-ask") !== null) return false;
  return target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement || target.isContentEditable;
}

/**
 * A function that says whether the user is typing: a key was pressed in a
 * text field (not one on an Ask card) less than TYPING_MS ago, or the
 * focus is in a text field that holds text (`holdsText`). A key pressed
 * anywhere else (Enter on the row that opens a conversation, an arrow in
 * a list) is not typing: the card's own guard keeps such a key from being
 * taken as an answer. `now` is the clock (epoch milliseconds).
 */
export function useTyping(now: () => number = Date.now): () => boolean {
  const lastKey = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (isTextField(event.target)) lastKey.current = now();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [now]);
  return useCallback(() => now() - lastKey.current < TYPING_MS || holdsText(document.activeElement), [now]);
}
