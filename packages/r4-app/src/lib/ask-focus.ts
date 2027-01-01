/**
 * The keyboard focus around an Ask card (UX review 2026-12-30,
 * web-next-rubric-08, decisions D1 and D3).
 *
 * - The card takes the focus when it appears. When it goes away again
 *   (answered, refused, dismissed) the focus must not be left on the page
 *   itself, where the next keys reach nothing: it goes back to where the
 *   card took it from, else to the message box (`useAskFocusReturn`).
 * - A card that did not take the focus (the user is typing) is answered
 *   only once it has it: `useTextFocus` says when a line must tell them.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { isTextField } from "./typing";

/** The message box of the conversation (console-ui's Composer). */
export const COMPOSER_INPUT = "textarea.r4-composer-input";

/** Shown by the card while the keys go to a text field outside it. */
export const ASK_AWAY_TEXT =
  "This card waits for your answer. Click it, or press Shift+Tab until it has the focus: what you type now goes into your message.";

function onPage(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body;
}

export function coarsePointer(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
}

function enabled(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.isConnected && !element.matches(":disabled");
}

/**
 * Put the focus back after an Ask card went away: on `origin` (what had
 * it before the card) when that can still take it, else on the message
 * box when it is enabled. Nothing is done while something other than the
 * page has the focus. The message box is skipped when the card was
 * answered by touch (`byKeys` false on a coarse pointer): focusing it
 * would open the on-screen keyboard over the answer.
 */
export function returnFocus(origin: Element | null, byKeys: boolean): void {
  if (!onPage()) return;
  if (enabled(origin)) origin.focus();
  if (!onPage() || (!byKeys && coarsePointer())) return;
  const box = document.querySelector(COMPOSER_INPUT);
  if (enabled(box)) box.focus();
}

/** Was the last thing the user did a key (true) or a pointer (false)? */
function useLastInputByKeys(): { current: boolean } {
  const byKeys = useRef(true);
  useEffect(() => {
    const onKey = (): void => {
      byKeys.current = true;
    };
    const onPointer = (): void => {
      byKeys.current = false;
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, []);
  return byKeys;
}

/**
 * `open`: is an Ask card on screen? Returns `remember`, to be called at
 * the moment a card takes the focus: it notes what has the focus then
 * (nothing new when that is the page or a card). When `open` becomes
 * false, `returnFocus` runs with it.
 */
export function useAskFocusReturn(open: boolean): () => void {
  const origin = useRef<Element | null>(null);
  const was = useRef(false);
  const byKeys = useLastInputByKeys();
  useEffect(() => {
    const closed = was.current && !open;
    was.current = open;
    if (!closed) return;
    const from = origin.current;
    origin.current = null;
    returnFocus(from, byKeys.current);
  }, [open, byKeys]);
  return useCallback(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && active.closest(".r4-ask") === null) origin.current = active;
  }, []);
}

/** True while the focus is in a text field outside an Ask card (the
 * message box): keys typed now are text, not answers. */
export function useTextFocus(): boolean {
  const [inText, setInText] = useState(() => isTextField(document.activeElement));
  useEffect(() => {
    const update = (): void => setInText(isTextField(document.activeElement));
    update();
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    return () => {
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
    };
  }, []);
  return inText;
}
