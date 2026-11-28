/**
 * The console's config directory (the theme file lives there): the r4
 * config home (config-home.ts).
 *
 * 2026-11-23: this read $R4_CONFIG_DIR, else ~/.config/r4, so the theme sat
 * outside the config home every other console and bridge file used.
 * R4_CONFIG_DIR is retired.
 *
 * ADR-104 D-3 (2026-10-31): this module used to also hold the console's own
 * per-project "always allow" rule file, read to answer approvals before the
 * companion saw them. The companion owns those rules now (one G14 loader);
 * `/settings rules` reads and edits them through the bridge
 * (`permission_rules.list` / `permission_rules.remove`).
 */

import { configHome } from "./config-home";

export function configRoot(env: Record<string, string | undefined> = process.env): string {
  return configHome(env);
}
