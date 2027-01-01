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

/**
 * The columns the tour's box may use (UX review 2026-12-30,
 * tui-next-rubric-24): at 200 columns the box, placed by the terminal's
 * width, was painted across the docked Tasks column. The next shell says
 * how wide its chat column is; unset, the terminal's width.
 */
let column: (() => number) | null = null;

export function setTourColumn(read: (() => number) | null): void {
  column = read;
}

export function tourColumn(terminalColumns: number): number {
  const own = column?.() ?? terminalColumns;
  return own > 0 ? Math.min(own, terminalColumns) : terminalColumns;
}
