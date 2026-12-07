/**
 * Which shell the guided tour speaks for (2026-12-04). The tour's text
 * names keys, and the two shells differ: F12, Alt+W, Ctrl+Q and Tab pane
 * focus exist only in the classic shell. shell2 (`R4_TUI_SHELL=next`) sets
 * "next" once at start (`startShell2`); the default keeps every classic
 * line as it was.
 */

export type TourShell = "classic" | "next";

let shell: TourShell = "classic";

export function setTourShell(next: TourShell): void {
  shell = next;
}

export function tourShell(): TourShell {
  return shell;
}
