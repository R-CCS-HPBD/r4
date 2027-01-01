/**
 * The accessibility switches the classic console was started with (UX
 * review 2026-12-30, rubric-26). `--ascii` / `R4_TUI_ASCII=1` and
 * `--reduced-motion` / `R4_TUI_REDUCED_MOTION=1` were resolved by the CLI
 * and handed only to the next shell and to plain mode: the default console
 * drew the same glyphs and the same spinner, and said nothing.
 *
 * Set once at boot (src/cli.tsx, before the first render); the environment
 * is read at module load so a test or an embedder without the CLI gets the
 * same answer. Deliberately no import from src/shell2.
 */

type Env = Record<string, string | undefined>;

export interface ConsoleA11y {
  /** ASCII marks in place of the console's own glyphs where it has a map. */
  ascii: boolean;
  /** No animation: a static mark in place of the spinner. */
  reducedMotion: boolean;
}

const ON_WORDS: ReadonlySet<string> = new Set(["1", "true", "yes", "on"]);

function envOn(env: Env, name: string): boolean {
  return ON_WORDS.has((env[name] ?? "").trim().toLowerCase());
}

/** The switches as the environment alone gives them. (`NO_COLOR` and
 * `--no-color` imply ASCII as in the next shell: the CLI resolves that and
 * sets it at boot.) */
export function a11yFromEnv(env: Env): ConsoleA11y {
  return {
    ascii: envOn(env, "R4_TUI_ASCII"),
    reducedMotion: envOn(env, "R4_TUI_REDUCED_MOTION") || (env["R4_TUI_STILL"] ?? "").trim() === "1",
  };
}

let current: ConsoleA11y = a11yFromEnv(typeof process !== "undefined" ? process.env : {});

/** Boot (and tests): the resolved switches of this run. */
export function setConsoleA11y(next: Partial<ConsoleA11y>): void {
  current = { ...current, ...next };
}

export function asciiMode(): boolean {
  return current.ascii;
}

export function reducedMotion(): boolean {
  return current.reducedMotion;
}

/** `unicode` normally, `ascii` in ASCII mode. */
export function glyph(unicode: string, ascii: string): string {
  return current.ascii ? ascii : unicode;
}

/** Said once at start in ASCII mode: what this console does and does not
 * draw in ASCII, and where a fully ASCII console is. */
export const ASCII_NOTICE =
  "ASCII mode: the spinner, the state marks, the prompt mark and the panel bars are ASCII. " +
  "Some lists and cards of this console still draw line and symbol characters. " +
  "For a fully ASCII console start it with --shell next --ascii, or with --plain.";
