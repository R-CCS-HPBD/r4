/**
 * The r4 config home, one rule shared with the console
 * (packages/r4-tui-v3/src/lib/config-home.ts) and the Python side
 * (`r4.config._resolve_config_dir`):
 *
 *   $R4_CONFIG_HOME (it names the r4 directory itself)
 *   else $XDG_CONFIG_HOME/r4
 *   else ~/.config/r4
 *
 * 2026-11-23: prompt-history.ts followed only R4_CONFIG_HOME and auth.ts only
 * XDG_CONFIG_HOME, so the extension read sources from one home and kept
 * prompts in another. Pure node — no vscode import.
 */
import { homedir } from "node:os";
import { join } from "node:path";

/** A leading "~" or "~/" in R4_CONFIG_HOME names `home`, as Python's
 * `Path.expanduser()` reads it: a quoted "~/x" (a launch config, a .env file)
 * made a literal "~" directory in the cwd here (review 2026-11-23). */
function expandHome(value: string, home: string): string {
  if (value === "~") return home;
  return value.startsWith("~/") ? join(home, value.slice(2)) : value;
}

export function configHome(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string {
  const explicit = env.R4_CONFIG_HOME?.trim();
  if (explicit) return expandHome(explicit, home);
  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg) return join(xdg, "r4");
  return join(home, ".config", "r4");
}
