/**
 * Saved key overrides of the classic shell, migrated by action name (plan
 * 2026-11-24 section 2.7). The file stays the classic one
 * (`lib/keymap-config.ts`: `{ "<command id>": "<chord>" }`, additive); this
 * module reads it as shell2 understands it. Pure but `loadMigratedOverrides`.
 *
 * - A classic command whose action shell2 has under another name is
 *   migrated: its chord does that shell2 action (`palette.open` is
 *   `palette`, `todos.toggle` is `tasks`, …). The defaults stay bound.
 * - Every other override is dropped with the reason, and the console says
 *   how many once (`migrationToast`): a pane key cannot come back.
 */

import { type KeymapOverrides, loadKeymapOverrides } from "../../lib/keymap-config";

/** The shell2 actions a saved chord may be bound to, and the default
 * chord each one is (the chord the shell already handles). */
export const SHELL2_ACTIONS: Readonly<Record<string, string>> = {
  palette: "ctrl+p",
  help: "f1",
  detail: "ctrl+o",
  tasks: "ctrl+t",
  sessions: "ctrl+k",
  "ask.next": "ctrl+g",
};

/** Classic command id → shell2 action. */
export const ACTION_RENAMES: Readonly<Record<string, string>> = {
  "palette.open": "palette",
  "help.toggle": "help",
  "transcript.verbose.toggle": "detail",
  "todos.toggle": "tasks",
  "space.goto.tasks": "tasks",
  "tab.new": "sessions",
  "tab.next": "sessions",
  "tab.prev": "sessions",
};

/** Why a classic command has no action in shell2, by id prefix. */
const DROP_REASONS: ReadonlyArray<[string, string]> = [
  ["space.goto.", "panes are removed"],
  ["approval.", "the Ask card's keys are fixed (digits, y a n)"],
  ["sessions.", "the Sessions inbox (^K) has its own keys"],
  ["mode.", "the composer's keys are fixed in this preview"],
  ["input.", "the composer's keys are fixed in this preview"],
];
const DEFAULT_DROP = "its pane or overlay is removed";
/** A chord without Ctrl or Alt that is not a function key types or edits
 * (`?`, `x`, Tab, Esc, an arrow): the composer, the Tasks list and the Ask
 * card need it, so a saved chord never takes it. */
export const PLAIN_KEY_DROP = "a key without Ctrl or Alt types or edits";
const COMMAND_CHORD = /^(?:(?:ctrl|alt)\+.+|(?:shift\+)?f\d{1,2})$/u;
/** Chords the composer keeps for itself (clear and quit, history search,
 * $EDITOR, new line). */
const COMPOSER_CHORDS: ReadonlySet<string> = new Set(["ctrl+c", "ctrl+r", "ctrl+e", "ctrl+j", "alt+enter", "ctrl+enter"]);
export const TAKEN_KEY_DROP = "shell2 uses that key for something else";

/** Why `chord` cannot stand for the shell2 chord `target`; undefined: it can. */
function chordDrop(chord: string, target: string): string | undefined {
  if (!COMMAND_CHORD.test(chord)) return PLAIN_KEY_DROP;
  const other = chord !== target && Object.values(SHELL2_ACTIONS).includes(chord);
  return other || COMPOSER_CHORDS.has(chord) ? TAKEN_KEY_DROP : undefined;
}

export interface DroppedOverride {
  cmd: string;
  key: string;
  reason: string;
}

export interface MigratedOverrides {
  /** Normalised chord → the default chord of its shell2 action. */
  chords: Record<string, string>;
  dropped: DroppedOverride[];
}

const MODIFIER_ORDER = ["ctrl", "alt", "shift"] as const;
const MODIFIER_ALIASES: Readonly<Record<string, string>> = { meta: "alt", option: "alt", control: "ctrl" };

/** `Shift+Ctrl+P`, `ctrl+shift+p` → `ctrl+shift+p`: the chord as
 * `composer/keys.ts` `chordOf` names a key event. */
export function normalizeChord(raw: string): string {
  const parts = raw
    .toLowerCase()
    .split("+")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  const name = parts.pop() ?? "";
  const mods = new Set(parts.map((part) => MODIFIER_ALIASES[part] ?? part));
  const prefix = MODIFIER_ORDER.filter((mod) => mods.has(mod)).map((mod) => `${mod}+`);
  return `${prefix.join("")}${name === "return" ? "enter" : name}`;
}

function dropReason(cmd: string): string {
  return DROP_REASONS.find(([prefix]) => cmd.startsWith(prefix))?.[1] ?? DEFAULT_DROP;
}

/** The classic overrides as shell2 understands them. */
export function migrateOverrides(overrides: KeymapOverrides): MigratedOverrides {
  const result: MigratedOverrides = { chords: {}, dropped: [] };
  for (const [cmd, key] of Object.entries(overrides)) {
    const action = Object.hasOwn(ACTION_RENAMES, cmd) ? ACTION_RENAMES[cmd] : undefined;
    const target = action === undefined ? undefined : SHELL2_ACTIONS[action];
    const chord = normalizeChord(key);
    const reason = target === undefined ? dropReason(cmd) : chordDrop(chord, target);
    // A saved chord that is the action's own default changes nothing: the
    // shell already handles it where it should (the Tasks list, the card).
    if (reason !== undefined) result.dropped.push({ cmd, key, reason });
    else if (chord !== target) result.chords[chord] = target as string;
  }
  return result;
}

/** The default chord a saved chord stands for; undefined when none does. */
export function overrideTarget(migrated: MigratedOverrides, chord: string): string | undefined {
  return Object.hasOwn(migrated.chords, chord) ? migrated.chords[chord] : undefined;
}

/** One toast for the whole migration; "" when the file had nothing. */
export function migrationToast(migrated: MigratedOverrides): string {
  const kept = Object.keys(migrated.chords).length;
  const dropped = migrated.dropped.length;
  if (kept + dropped === 0) return "";
  const parts = [kept > 0 ? `${kept} migrated` : "", dropped > 0 ? `${dropped} dropped (${migrated.dropped[0]?.reason})` : ""];
  return `saved key overrides: ${parts.filter((part) => part !== "").join(", ")} · ? lists the keys`;
}

/** The overrides file of the classic shell, migrated. */
export function loadMigratedOverrides(load: () => KeymapOverrides = loadKeymapOverrides): MigratedOverrides {
  return migrateOverrides(load());
}
