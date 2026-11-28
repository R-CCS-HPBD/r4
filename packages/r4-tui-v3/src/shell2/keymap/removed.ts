/**
 * Keys the classic shell had that shell2 removed on purpose (plan
 * 2026-11-24 section 2.7, "Removed or changed on purpose"). For one release
 * each removed key answers with a toast that names its replacement. Pure.
 *
 * The two keys that changed meaning (Ctrl+T: Tasks, no longer the Logs
 * pane; Ctrl+G: the oldest Ask, no longer transcript focus) just do their
 * new job: a toast on them would cover the footer keys of the page they
 * open. The help page lists both.
 */

/** A removed key: what to use instead. */
export const REMOVED_KEYS: Readonly<Record<string, string>> = {
  f2: "F2 (Research) is removed: research loops are Tasks (^T)",
  f3: "F3 (Tasks pane) is removed: ^T opens Tasks",
  f4: "F4 (Knowledge) is removed: /knowledge opens the Library",
  f5: "F5 (Infrastructure) is removed: /infra opens Compute",
  f6: "F6 (Workflow builder) is removed: loops are Tasks (^T)",
  f7: "F7 (Settings) is removed: /settings",
  f9: "F9 (activity tray) is removed: the Thread and Tasks show the work; /log for the log",
  f12: "F12 is removed: ? or F1 opens help",
  "ctrl+shift+h": "Ctrl+Shift+H is removed: ? or F1 opens help",
  "alt+t": "Alt+T is removed: thinking is a block of the Thread; ^O opens every fold",
  "alt+w": "Alt+W is removed: /workflow graph <id>",
  "ctrl+q": "Ctrl+Q is removed: Ctrl+C twice quits",
};

/** The toast of a removed key; undefined for a key that is not one. */
export function removedKeyToast(chord: string): string | undefined {
  return Object.hasOwn(REMOVED_KEYS, chord) ? REMOVED_KEYS[chord] : undefined;
}
