/**
 * The host of the setup overlays in shell2 (lane UX-S6c). The overlays are
 * the classic components, unchanged (`classic-overlays.tsx`); this host
 * mounts the ones whose flag is set, absolutely positioned over the shell,
 * and tells the shell whether one is open: while one is, the composer is
 * not focused and the overlay's own input has the keys (Esc is the shell's:
 * the classic modal sweep, as in the classic keymap).
 */

import { type Component, For, Show } from "solid-js";

export interface OverlayEntry {
  name: string;
  open: () => boolean;
  view: Component;
}

/** The names of the open overlays, in table order. */
export function openOverlays(entries: readonly OverlayEntry[]): string[] {
  return entries.filter((entry) => entry.open()).map((entry) => entry.name);
}

export function CommandOverlays(props: { entries: readonly OverlayEntry[] }) {
  return (
    <For each={props.entries}>
      {(entry) => (
        <Show when={entry.open()}>
          <entry.view />
        </Show>
      )}
    </For>
  );
}
