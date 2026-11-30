/**
 * The host of the setup overlays in shell2 (lane UX-S6c). The overlays are
 * the classic components, unchanged (`classic-overlays.tsx`); this host
 * mounts the ones whose flag is set, absolutely positioned over the shell,
 * and tells the shell whether one is open: while one is, the composer is
 * not focused and the overlay's own input has the keys. Esc invokes the
 * entry's single-layer close when present, else the classic modal sweep.
 */

import { type Component, For, Show } from "solid-js";

export interface OverlayEntry {
  name: string;
  open: () => boolean;
  view: Component;
  /** Optional single-layer Esc owner; the generic modal sweep is the default. */
  close?: () => void;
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
