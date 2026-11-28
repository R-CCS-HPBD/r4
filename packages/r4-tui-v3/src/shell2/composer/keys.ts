/**
 * One name per key chord (pure). `enter`, `shift+tab`, `alt+enter`,
 * `ctrl+j`, `up`, `?`: the composer's key tables are keyed by these.
 */

import type { ComposerKey } from "./types";

const NAME_ALIASES: Record<string, string> = {
  return: "enter",
  esc: "escape",
  backtab: "shift+tab",
  // Ctrl+J arrives as the linefeed key on a legacy terminal.
  linefeed: "ctrl+j",
};

/** A key that types one character: its chord is the character itself, so
 * `?` is `?` whether or not the terminal reports Shift with it. */
function typedChar(key: ComposerKey): string | null {
  if (key.ctrl || key.meta || key.option) return null;
  const seq = key.sequence ?? "";
  if ([...seq].length === 1 && seq >= " " && seq !== "\x7f") return seq;
  return null;
}

function modifiers(key: ComposerKey): string {
  const alt = key.meta || key.option;
  return `${key.ctrl ? "ctrl+" : ""}${alt ? "alt+" : ""}${key.shift ? "shift+" : ""}`;
}

/** The chord of one key event. */
export function chordOf(key: ComposerKey): string {
  const typed = typedChar(key);
  if (typed !== null && typed !== " ") return typed;
  const raw = (key.name ?? "").toLowerCase();
  const name = NAME_ALIASES[raw] ?? raw;
  if (name.includes("+")) return name;
  return `${modifiers(key)}${name}`;
}

const MODIFIER_FLAGS: Record<string, keyof ComposerKey> = {
  ctrl: "ctrl",
  alt: "meta",
  shift: "shift",
};

const NAMED_SEQUENCES: Record<string, string> = {
  enter: "\r",
  tab: "\t",
  escape: "\x1b",
  space: " ",
};

/** The key event a chord names (`shift+tab`, `ctrl+r`, `a`): what the
 * headless harness and the tests feed to the model. */
export function keyOf(chord: string): ComposerKey {
  if ([...chord].length === 1) return { name: chord, sequence: chord };
  const parts = chord.split("+");
  const name = parts.pop() ?? "";
  const key: ComposerKey = { name: name === "enter" ? "return" : name };
  for (const part of parts) {
    const flag = MODIFIER_FLAGS[part];
    if (flag) (key as unknown as Record<string, unknown>)[flag] = true;
  }
  if (parts.length === 0 && NAMED_SEQUENCES[name]) key.sequence = NAMED_SEQUENCES[name];
  return key;
}
