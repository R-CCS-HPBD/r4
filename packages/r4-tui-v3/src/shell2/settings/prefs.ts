/**
 * The console's own preferences as the Settings page reads them (next-shell
 * parity wave, 2026-12-24; audit rows IC-13, IC-14, IC-18): the theme, the
 * completion bell, the status line, the mouse, where Tasks sits, and the
 * accessibility settings this process started with.
 *
 * Until now the Settings rows named the command (`/theme`) and not the
 * value, and the accessibility rows could not say whether an option was on.
 *
 * `consolePrefs` reads what a module can read without the classic store:
 * the theme (`../../themes`), the status-line file (`../../lib/statusline`)
 * and the settings of this process (`./active`). The bell switch lives in
 * the classic workspace and the mouse in the renderer, so the app hands
 * those two in.
 */

import { readStatuslineCommand } from "../../lib/statusline";
import { currentThemeName } from "../../themes";
import { activeA11y } from "./active";
import type { A11ySettings } from "./types";

export interface ConsolePrefs {
  /** The theme's name (`r4-dark`, `high-contrast`, …). */
  theme: string;
  /** The completion bell rings after a long turn. */
  bell: boolean;
  /** The status-line command; "" when none is set. */
  statusline: string;
  /** The console has the mouse (wheel, click, drag copy). */
  mouse: boolean;
  /** `auto`, `docked` or `off`: where the Tasks column sits. */
  tasks: string;
  a11y: Readonly<A11ySettings>;
}

/** What the app knows and a module cannot read. */
export interface LivePrefs {
  bell: boolean;
  mouse: boolean;
  tasks?: string;
}

/** The preferences now. A reader that throws (a theme not loaded yet, a
 * file that cannot be read) gives "" for its value, never a broken page. */
export function consolePrefs(live: LivePrefs): ConsolePrefs {
  return {
    theme: attempt(currentThemeName),
    bell: live.bell,
    statusline: attempt(readStatuslineCommand),
    mouse: live.mouse,
    tasks: live.tasks ?? "auto",
    a11y: activeA11y(),
  };
}

function attempt(read: () => string): string {
  try {
    return read();
  } catch {
    return "";
  }
}
