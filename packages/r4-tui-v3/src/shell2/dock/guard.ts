/**
 * Type-ahead guard (UX review 2026-12-30, findings rubric-01 / persona-01,
 * decision D1): a card that takes the keys by itself appears under the
 * user's hands. A key pressed within `GUARD_MS` of that moment, or as part
 * of a run of keys that began before it, was meant for the composer: it is
 * never an answer. Pure.
 *
 * The guard is for a card that ARRIVED. A card the user opened (Ctrl+G, a
 * Needs you row, /rewind) has none.
 */

/** A key this soon after the card took the keys is not an answer. */
export const GUARD_MS = 600;
/** Keys closer together than this are one run of typing. */
export const BURST_MS = 400;

export interface Guard {
  /** When the card took the keys, epoch milliseconds. */
  focusedAt: number;
  /** The last key before now; undefined: none is known. */
  lastKeyAt?: number;
  /** The run of typing that was under way when the card arrived goes on. */
  burst: boolean;
}

/** The guard of a card that took the keys at `focusedAt`; `lastKeyAt` is
 * the last key pressed before that, anywhere in the shell. */
export function guardStart(focusedAt: number, lastKeyAt?: number): Guard {
  const burst = lastKeyAt !== undefined && focusedAt - lastKeyAt < BURST_MS;
  return lastKeyAt === undefined ? { focusedAt, burst } : { focusedAt, lastKeyAt, burst };
}

/**
 * One key at `at`. `guarded`: it is not an answer. That is so within
 * `guardMs` of `focusedAt`, and while the run goes on (this key less than
 * `BURST_MS` after the one before it, every key since the card arrived
 * likewise). `guardMs` of 0 or less switches the guard off.
 */
export function guardKey(guard: Guard, at: number, guardMs: number = GUARD_MS): { guard: Guard; guarded: boolean } {
  const burst = guard.burst && guard.lastKeyAt !== undefined && at - guard.lastKeyAt < BURST_MS;
  const next: Guard = { focusedAt: guard.focusedAt, lastKeyAt: at, burst };
  if (guardMs <= 0) return { guard: next, guarded: false };
  return { guard: next, guarded: burst || at - guard.focusedAt < guardMs };
}

/** What a guarded key becomes. `compose`: its character goes to the
 * composer and the card gives the keys back. `drop`: nothing, with a hint
 * (Enter, Esc, Tab and Backspace must not act on a card nobody has read).
 * `pass`: the key is harmless under a guard (arrows move, shell chords are
 * the shell's). */
export type GuardedKey = "compose" | "drop" | "pass";

const PASS: ReadonlySet<string> = new Set(["up", "down", "pageup", "pagedown", "f1"]);

export function guardedKey(chord: string): GuardedKey {
  if (PASS.has(chord) || chord.startsWith("ctrl+") || chord.startsWith("alt+")) return "pass";
  return chord === "space" || [...chord].length === 1 ? "compose" : "drop";
}

/**
 * The guard's length for this process. `R4_CARD_GUARD_MS` (a whole number
 * of milliseconds, 0 switches it off) wins. Under a test runner
 * (`NODE_ENV=test`, which `bun test` sets and the pty journeys inherit)
 * the default is 0: a test answers a card within milliseconds of drawing
 * it, which is exactly what the guard exists to refuse. The tests of the
 * guard itself set the length. `override` (the app's `cardGuardMs` prop)
 * wins over both.
 */
export function guardMsOf(env: Readonly<Record<string, string | undefined>>, override?: number): number {
  if (override !== undefined) return override;
  const raw = env.R4_CARD_GUARD_MS;
  if (raw !== undefined && /^\d+$/u.test(raw.trim())) return Number(raw.trim());
  return env.NODE_ENV === "test" ? 0 : GUARD_MS;
}
