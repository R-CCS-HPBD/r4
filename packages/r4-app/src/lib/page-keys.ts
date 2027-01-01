/**
 * The page's keys in the browser (lib/keys.ts decides; this listens) and
 * where the focus goes around the message box (UX review 2026-12-30,
 * web-next-rubric-05, -rubric-36 and web-next-persona-03).
 */

import { useEffect, useRef } from "react";

import { COMPOSER_INPUT, coarsePointer } from "./ask-focus";
import { type PageAction, type PagePlace, pageAction } from "./keys";

/** A Thread (ThreadPane.tsx): focusable while it is not on screen yet. */
const THREAD = ".r4-app-thread";
const TEXT = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";

/** A dialog that takes the whole page (the Keys overlay). */
const MODAL = "[role='dialog'][aria-modal='true'], dialog[open]";

/** Is a dialog open over the page? Keys then belong to it wherever the
 * focus is (a click on its text can leave the focus on the page). */
export function modalOpen(): boolean {
  return document.querySelector(MODAL) !== null;
}

function isEmptyBox(target: Element): boolean {
  return target instanceof HTMLTextAreaElement && target.matches(COMPOSER_INPUT) && target.value === "";
}

function placeIn(target: Element): PagePlace {
  if (target.closest("dialog, [role='dialog']") !== null) return "dialog";
  if (target.closest(".r4-ask") !== null) return "card";
  if (isEmptyBox(target)) return "box";
  return target.closest(TEXT) === null ? "page" : "text";
}

/** Where a key event happened (lib/keys.ts `PagePlace`). */
export function placeOf(target: EventTarget | null): PagePlace {
  if (modalOpen()) return "dialog";
  return target instanceof Element ? placeIn(target) : "page";
}

export type PageHandlers = Readonly<Partial<Record<PageAction, () => void>>>;

function isIme(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

function actionOf(event: KeyboardEvent): PageAction | undefined {
  if (event.defaultPrevented || isIme(event)) return undefined;
  const press = { key: event.key, code: event.code, ctrl: event.ctrlKey, alt: event.altKey, meta: event.metaKey };
  return pageAction(press, placeOf(event.target));
}

/**
 * Listens on the document: a key of the page (lib/keys.ts) calls its
 * handler. A key without a handler is left alone. The browser's own use
 * of the key is prevented, except for `slash`: the `/` is then typed
 * into the message box that just took the focus.
 */
export function usePageKeys(handlers: PageHandlers): void {
  const current = useRef(handlers);
  current.current = handlers;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const action = actionOf(event);
      const handler = action === undefined ? undefined : current.current[action];
      if (handler === undefined) return;
      if (action !== "slash") event.preventDefault();
      handler();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}

/** The message box under `root`, when it can take the focus. */
export function composerBox(root: ParentNode | null = document): HTMLTextAreaElement | undefined {
  const box = root?.querySelector<HTMLTextAreaElement>(COMPOSER_INPUT) ?? null;
  return box !== null && !box.disabled ? box : undefined;
}

/** Was the last thing the user did a key (true) or a pointer (false)?
 * Called once, by the page: a conversation that comes on screen after the
 * press must know how it was asked for. */
export function useByKeys(): { current: boolean } {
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

/** Focusing the message box after a touch would open the on-screen
 * keyboard over what the user just asked to see. */
export function mayFocusBox(byKeys: boolean): boolean {
  return byKeys || !coarsePointer();
}

function inTextElsewhere(scope: HTMLElement): boolean {
  const active = document.activeElement;
  return active instanceof HTMLElement && !scope.contains(active) && active.matches(TEXT);
}

/** One request for a conversation. */
export interface Arrival {
  /** Changes with each request (0: none yet). */
  key: number;
  /** New chat: there is nothing to read in it, so its message box takes
   * the focus also after a touch. */
  fresh: boolean;
}

/**
 * The user asked for a conversation (New chat, a row of the list): the
 * message box takes the focus, so what they type next is their message.
 *
 * Until the conversation is on screen (`ready`) the focus waits on its
 * Thread (`THREAD`, focusable while it loads), not on the button that was
 * pressed. Once it is, the box takes the focus, unless an Ask card is
 * open (`hasAsk`: the card takes it, ThreadPane.tsx), the user went on
 * typing in another field, or they opened an existing conversation by
 * touch (`byKeys`, the page's `useByKeys`: the on-screen keyboard would
 * cover what they came to read).
 *
 * Returns the key of the last arrival that was dealt with.
 */
export function useArrivalFocus(
  arrival: Arrival,
  ready: boolean,
  hasAsk: boolean,
  root: { current: HTMLElement | null },
  byKeys: { current: boolean },
): { current: number } {
  const handled = useRef(0);
  const { key, fresh } = arrival;
  useEffect(() => {
    const scope = root.current;
    if (key === handled.current || scope === null) return;
    const free = !inTextElsewhere(scope) && (fresh || mayFocusBox(byKeys.current));
    if (!ready) {
      if (free) scope.querySelector<HTMLElement>(THREAD)?.focus();
      return;
    }
    handled.current = key;
    if (free && !hasAsk) composerBox(scope)?.focus();
  }, [key, fresh, ready, hasAsk, root, byKeys]);
  return handled;
}
