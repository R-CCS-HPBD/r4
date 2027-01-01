/**
 * What the user types while the conversation they asked for is not on
 * screen yet (UX review 2026-12-30, web-next-persona-03, decision D3).
 *
 * New chat asks the server for a session, and a conversation opened from
 * the list waits for its stream: for that long there is no message box to
 * type into, and the focus is still on the button that was pressed. A
 * sentence typed then used to press New chat again with every Space. Now
 * the keys are kept from the moment the user asks, and are put into the
 * message box when it is there: nothing typed is lost, and nothing typed
 * presses a button.
 *
 * The kept text is held here, whole, until the message box has the focus
 * (so Backspace corrects it for as long as it is kept), and the page shows
 * it meanwhile (`shown`, App.tsx `KeptLine`): nobody types blind. When the
 * chat cannot be started the text is not forgotten: it goes into the
 * message box that is on screen, or, where there is none, into the next
 * conversation that comes on screen.
 */

import { useEffect, useMemo, useRef, useState } from "react";

import { COMPOSER_INPUT } from "./ask-focus";
import { placeOf } from "./page-keys";

/** One key press while keys are kept. */
export interface AheadPress {
  key: string;
  ctrl?: boolean;
  alt?: boolean;
  meta?: boolean;
  /** The key belongs to an IME composition. */
  composing?: boolean;
}

export type AheadStep =
  /** The key is kept from the control under the focus; `text` is what is
   * kept now. */
  | { kind: "keep"; text: string }
  /** The user moved on (Tab, Escape): keep no more keys. The key is the
   * control's. */
  | { kind: "end" }
  /** Not a key of a message: the control under the focus has it. */
  | { kind: "pass" };

const PASS: AheadStep = { kind: "pass" };
const ENDS: readonly string[] = ["Escape", "Tab"];

function isChord(press: AheadPress): boolean {
  return press.ctrl === true || press.alt === true || press.meta === true;
}

/** Backspace and Enter with `text` kept. */
function edit(text: string, key: string): AheadStep {
  if (text === "") return PASS;
  // Enter is not a send here: the user sees the text in the box first.
  return { kind: "keep", text: key === "Backspace" ? text.slice(0, -1) : text };
}

/** One character: kept, but for a space before any other. */
function character(text: string, key: string, begun: boolean): AheadStep {
  return { kind: "keep", text: !begun && key === " " ? text : text + key };
}

/**
 * What `press` does while `text` is kept. `begun`: a character was kept
 * before (`text` may be empty again: Backspace took it).
 *
 * - A chord (Ctrl, Alt, ⌘) or a key of an IME composition: `pass`.
 * - Escape, Tab: `end`.
 * - A character (a key of length 1): kept, appended to `text`. A space
 *   before any other character (not `begun`) is kept and dropped (it
 *   would press the button again, and a message does not start with one).
 * - Backspace with text kept: the last character goes. Enter with text
 *   kept: kept, nothing changes (it must not press the button again and
 *   start over). Either with nothing kept: `pass`.
 * - Any other key: `pass`.
 */
export function aheadStep(text: string, press: AheadPress, begun: boolean = text !== ""): AheadStep {
  if (press.composing === true || isChord(press)) return PASS;
  if (ENDS.includes(press.key)) return { kind: "end" };
  if (press.key.length === 1) return character(text, press.key, begun);
  return press.key === "Backspace" || press.key === "Enter" ? edit(text, press.key) : PASS;
}

/** The kept text as the page shows it while it is in no message box. */
export interface KeptText {
  text: string;
  /** The chat it was typed for could not be started: it waits for the
   * next conversation. */
  held: boolean;
  /** The text is an example request the user pressed, unchanged: they did
   * not type it. */
  chosen: boolean;
}

export interface TypeAhead {
  /** The user asked for a conversation: keep what they type from now.
   * Text that waits since a failed New chat stays: it is for this one.
   * `draft`: words the user chose for it (an example request of the home
   * page); they are kept like typed ones and put into the message box,
   * unsent. Typed text that already waits wins over them (D3); an example
   * that waits since a failed start gives way to the one chosen now. */
  start: (draft?: string) => void;
  /** The request is arrival number `key` (App.tsx `Arrival`): the
   * conversation that handles it may take the text. */
  bind: (key: number) => void;
  /** The text kept for arrival `key` (then forgotten), or undefined when
   * nothing is kept for it. */
  take: (key: number) => string | undefined;
  /** Are keys still being kept? */
  keeping: () => boolean;
  /** Keep no more, forget the rest. */
  end: () => void;
  /** The chat could not be started: keep no more keys, and hand the text
   * to the conversation of arrival `key` (the one on screen, or the next
   * that comes). */
  fail: (key: number) => void;
  /** The text to show while it is kept; undefined when there is none. */
  shown: () => KeptText | undefined;
}

interface Kept {
  keeping: boolean;
  text: string;
  /** A character was kept since `start`. */
  begun: boolean;
  /** The arrival the text is for; -1: none yet. */
  key: number;
  /** The text waits since a failed New chat. */
  held: boolean;
  /** The text is the example request the user pressed, as it was. */
  chosen: boolean;
}

const NONE = -1;
const IDLE: Kept = { keeping: false, text: "", begun: false, key: NONE, held: false, chosen: false };

/** Does the text that waits stay when the user asks for a conversation
 * with `draft`? Typed text always does; an example only when no other
 * example was chosen now. */
function waits(kept: Kept, draft: string): boolean {
  if (!kept.held) return false;
  return !kept.chosen || draft === "";
}

/** `kept` when the user asks for a conversation. */
function started(kept: Kept, draft = ""): Kept {
  const stays = waits(kept, draft);
  const text = stays ? kept.text : draft;
  const chosen = stays ? kept.chosen : draft !== "";
  return { keeping: true, text, begun: text !== "", key: NONE, held: false, chosen };
}

function failed(kept: Kept, key: number): Kept {
  return { ...kept, keeping: false, key, held: kept.text !== "" };
}

function shownOf(kept: Kept): KeptText | undefined {
  return kept.text === "" ? undefined : { text: kept.text, held: kept.held, chosen: kept.chosen };
}

function sameShown(a: KeptText | undefined, b: KeptText | undefined): boolean {
  return a?.text === b?.text && a?.held === b?.held && a?.chosen === b?.chosen;
}

/** Keys count where they would be the message box's next: on the page,
 * a button or a row, and in the message box itself. Not in another text
 * field, on an Ask card or in a dialog. */
function isMine(target: EventTarget | null): boolean {
  if (target instanceof Element && target.matches(COMPOSER_INPUT)) return true;
  return placeOf(target) === "page";
}

function pressOf(event: KeyboardEvent): AheadPress {
  return {
    key: event.key,
    ctrl: event.ctrlKey,
    alt: event.altKey,
    meta: event.metaKey,
    composing: event.isComposing || event.keyCode === 229,
  };
}

/** One keydown while keys may be kept; true when it changed what is kept. */
function onKeyDown(kept: Kept, event: KeyboardEvent): boolean {
  if (!kept.keeping || !isMine(event.target)) return false;
  const step = aheadStep(kept.text, pressOf(event), kept.begun);
  if (step.kind === "end") kept.keeping = false;
  if (step.kind !== "keep") return false;
  // Before any other listener: the key presses no button, runs no key of
  // the page and is not typed twice.
  event.preventDefault();
  event.stopPropagation();
  kept.text = step.text;
  kept.begun = kept.begun || step.text !== "";
  kept.held = false;
  // Changed by a key: the text is the user's own now.
  kept.chosen = false;
  return true;
}

/**
 * The keys kept for the next conversation. Lives as long as the page;
 * each change of what is kept draws the page again, so that the kept text
 * is shown and the conversation on screen takes it (`useTypedAhead`). A
 * pointer press ends the keeping: the user chose where to go on (the text
 * kept so far still goes to the conversation).
 */
export function useTypeAhead(): TypeAhead {
  const kept = useRef<Kept>({ ...IDLE });
  const [, setTick] = useState(0);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (onKeyDown(kept.current, event)) setTick((count) => count + 1);
    };
    const onPointer = (): void => {
      kept.current.keeping = false;
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, []);
  return useMemo(() => {
    /** `next` is kept from now; the page is drawn again when it shows
     * something else. */
    const set = (next: Kept): void => {
      const before = shownOf(kept.current);
      const after = shownOf(next);
      kept.current = next;
      if (!sameShown(before, after)) setTick((count) => count + 1);
    };
    return {
      start: (draft?: string) => set(started(kept.current, draft)),
      bind: (key: number) => {
        kept.current.key = key;
      },
      take: (key: number) => {
        if (kept.current.key !== key) return undefined;
        const text = kept.current.text;
        set({ ...kept.current, text: "", held: false, chosen: false });
        return text;
      },
      keeping: () => kept.current.keeping,
      end: () => set({ ...IDLE }),
      fail: (key: number) => set(failed(kept.current, key)),
      shown: () => shownOf(kept.current),
    };
  }, []);
}

/**
 * The conversation that handles arrival `key` takes the kept text, once:
 * when it is `settled()` (its message box has the focus, or it will not
 * come on screen) or no more keys are kept (Tab, a pointer press, a failed
 * New chat). `append(text)` puts it at the end of its message box. Until
 * then the text stays kept, so that Backspace corrects it and no key
 * falls between the kept ones and the ones typed into the box.
 */
export function useTypedAhead(typed: TypeAhead, key: number, settled: () => boolean, append: (text: string) => void): void {
  useEffect(() => {
    if (typed.keeping() && !settled()) return;
    const text = typed.take(key);
    if (text === undefined) return;
    if (text !== "") append(text);
    typed.end();
  });
}
