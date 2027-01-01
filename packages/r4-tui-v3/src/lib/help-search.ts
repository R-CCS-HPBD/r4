/**
 * The help overlay's search text (UX review 2026-12-30, rubric-24). It
 * lives outside the overlay because Esc on the help layer is taken by the
 * keymap's modal layer (keymap/store-claims) before the overlay's own key
 * handler: Esc clears a search first and closes help only when none is
 * typed, so both places read the same text.
 */

import { createSignal } from "solid-js";

const [filter, setFilter] = createSignal("");

export function helpSearch(): string {
  return filter();
}

export function setHelpSearch(text: string): void {
  setFilter(text);
}

/** Esc on the help layer: true when a search was cleared (help stays). */
export function clearHelpSearch(): boolean {
  if (!filter()) return false;
  setFilter("");
  return true;
}
