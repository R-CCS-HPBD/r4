/**
 * The r4 config home, one rule for every console and VS Code site and the
 * Python side (`r4.config._resolve_config_dir`):
 *
 *   $R4_CONFIG_HOME (it names the r4 directory itself)
 *   else $XDG_CONFIG_HOME/r4
 *   else ~/.config/r4
 *
 * 2026-11-23: the console resolved R4_CONFIG_HOME for some files,
 * R4_CONFIG_DIR for the theme and XDG_CONFIG_HOME for project data, while the
 * companion bridge it spawns read only XDG_CONFIG_HOME, so one console
 * process used two homes. vscode-extension/src/config-home.ts mirrors this.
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
