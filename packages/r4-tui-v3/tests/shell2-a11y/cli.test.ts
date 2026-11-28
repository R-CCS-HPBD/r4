/**
 * Lane UX-S7: `--plain` and the other switches in the TUI's own command
 * line. --smoke stops after the module graph of plain mode loaded.
 */

import { expect, test } from "bun:test";
import { main } from "../../src/cli";
import { setActiveA11y } from "../../src/shell2/settings/active";

test("--plain --smoke loads plain mode and renders nothing", async () => {
  const before = process.exitCode;
  await main(["--plain", "--smoke"]);
  expect(process.exitCode).toBe(before);
  setActiveA11y();
});

test("--help names every switch and NO_COLOR", async () => {
  const lines: string[] = [];
  const log = console.log;
  console.log = (text: string) => void lines.push(String(text));
  try {
    await main(["--help"]);
  } finally {
    console.log = log;
  }
  const help = lines.join("\n");
  for (const flag of ["--plain", "--no-color", "--ascii", "--reduced-motion", "--no-mouse", "NO_COLOR", "R4_TUI_MOUSE=off"]) {
    expect(help).toContain(flag);
  }
});
