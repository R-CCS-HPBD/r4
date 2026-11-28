/**
 * `resolveA11y(argv, env)`: the accessibility settings from the command
 * line and the environment (lane UX-S7). Pure. A switch only turns a
 * setting on (or the mouse off); nothing on the command line turns one
 * back, so `NO_COLOR` in the environment always holds.
 */

import { A11Y_ENV, A11Y_FLAGS, type A11ySettings } from "./types";

type Env = Record<string, string | undefined>;

const ON_WORDS: ReadonlySet<string> = new Set(["1", "true", "yes", "on"]);
const OFF_WORDS: ReadonlySet<string> = new Set(["0", "false", "no", "off"]);

function word(env: Env, name: string): string {
  return (env[name] ?? "").trim().toLowerCase();
}

/** `1`, `true`, `yes`, `on` (any case, blanks trimmed); anything else is off. */
export function envOn(env: Env, name: string): boolean {
  return ON_WORDS.has(word(env, name));
}

function asked(argv: readonly string[], flag: string, env: Env, name: string): boolean {
  return argv.includes(flag) || envOn(env, name);
}

/** no-color.org: present and not an empty string, whatever the value. */
function noColor(argv: readonly string[], env: Env): boolean {
  return argv.includes(A11Y_FLAGS.noColor) || (env[A11Y_ENV.noColor] ?? "") !== "";
}

function mouseOff(argv: readonly string[], env: Env): boolean {
  return argv.includes(A11Y_FLAGS.noMouse) || OFF_WORDS.has(word(env, A11Y_ENV.mouse));
}

export function resolveA11y(argv: readonly string[] = [], env: Env = process.env): A11ySettings {
  const plain = asked(argv, A11Y_FLAGS.plain, env, A11Y_ENV.plain);
  const color = !noColor(argv, env);
  return {
    plain,
    color,
    ascii: !color || asked(argv, A11Y_FLAGS.ascii, env, A11Y_ENV.ascii),
    reducedMotion: plain || asked(argv, A11Y_FLAGS.reducedMotion, env, A11Y_ENV.reducedMotion),
    mouse: !mouseOff(argv, env),
  };
}
