#!/usr/bin/env bun
/**
 * CLI entry point.
 */

import { render } from "@opentui/solid";
import { App } from "./app";
import { resetWorkspace } from "./stores";
import { resolveBootFlags, setDemoVisuals } from "./lib/console-mode";
import { type ShellName, UnknownShellError, resolveShell } from "./shell2/state/flag";
import { resolveA11y } from "./shell2/settings/a11y";
import type { A11ySettings } from "./shell2/settings/types";
import { setConsoleA11y } from "./lib/a11y-flags";
import pkg from "../package.json" with { type: "json" };

const HELP = `r4-console-v3 — R4 Research Operations Console

Usage: r4-console-v3 [options]

Options:
  --demo         Enable demo visuals and fixture data (offline exploration)
  --shell <name> classic (default) or next: the rewritten shell, a preview
  --smoke        Initialize and exit without rendering (CI/self-test)
  --plain        Print the session as plain lines: no full screen, no spinner
                 (screen readers, pipes); stdin lines are messages and answers
  --no-color     No colour of its own (same as NO_COLOR); ASCII state glyphs
                 (the classic shell keeps its colours and takes the ASCII marks)
  --ascii        ASCII state glyphs (* ? + x ! # o)
  --reduced-motion  A static mark in place of the spinner; nothing animates
  --no-mouse     Leave the mouse to the terminal (native selection)
  --version, -v  Print version and exit
  --help, -h     Show this help and exit

Environment:
  R4_TUI_BACKEND=offline|cli   Force a data source (default: probe for r4 CLI)
  R4_TUI_DEMO=1                Same as --demo (demo visuals + fixtures)
  R4_TUI_SHELL=classic|next    Same as --shell (the argument wins)
  NO_COLOR=<any>               Same as --no-color (no-color.org)
  R4_TUI_PLAIN=1, R4_TUI_ASCII=1, R4_TUI_REDUCED_MOTION=1, R4_TUI_MOUSE=off
                               Same as --plain, --ascii, --reduced-motion, --no-mouse
  R4_TUI_PYTHON=<path>         Python with \`r4\` installed (set automatically by \`r4 console\`)

The classic shell and the switches: --plain, --reduced-motion and --no-mouse
hold in full. With --ascii its spinner, state marks, prompt mark and panel
bars are ASCII; some lists and cards still draw line and symbol characters,
and it says so when it starts. For a fully ASCII console use
--shell next --ascii, or --plain.
`;

/** The shell to start; null (exit code 2, one line on stderr) for a name
 * that is not a shell: a typo must not start the classic shell silently. */
function shellOrRefuse(argv: string[]): ShellName | null {
  try {
    return resolveShell(argv);
  } catch (err) {
    if (!(err instanceof UnknownShellError)) throw err;
    console.error(`r4-console-v3: ${err.message}`);
    process.exitCode = 2;
    return null;
  }
}

/** `--help` and `--version` print and end the run. */
function printedInfo(argv: string[]): boolean {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(HELP);
    return true;
  }
  if (argv.includes("--version") || argv.includes("-v")) {
    console.log(pkg.version);
    return true;
  }
  return false;
}

/** shell2 (UI overhaul plan 2026-11-24, UI-D1): loaded only when asked for,
 * so the classic shell's start is what it was. --smoke stops after the
 * import, which proves the module graph loads. */
async function startNextShell(forceOffline: boolean, smoke: boolean, a11y: A11ySettings): Promise<void> {
  const { startShell2 } = await import("./shell2");
  if (!smoke) startShell2({ forceOffline, a11y });
}

/** Plain mode (lane UX-S7): no renderer at all; the exit code is the run's. */
async function startPlain(forceOffline: boolean, smoke: boolean, a11y: A11ySettings): Promise<void> {
  const { runPlain } = await import("./shell2/plain/run");
  if (smoke) return;
  process.exitCode = await runPlain({ forceOffline, a11y });
}

export async function main(argv: string[] = []): Promise<void> {
  if (printedInfo(argv)) return;
  const shell = shellOrRefuse(argv);
  if (shell === null) return;
  const boot = resolveBootFlags(argv);
  if (boot.demoVisuals) {
    process.env["R4_TUI_DEMO"] = "1";
  }
  const smoke = argv.includes("--smoke");
  const a11y = resolveA11y(argv, process.env);
  if (a11y.plain) return startPlain(boot.forceOffline, smoke, a11y);
  if (shell === "next") return startNextShell(boot.forceOffline, smoke, a11y);
  resetWorkspace();
  if (smoke) return;
  setDemoVisuals(boot.demoVisuals);
  // The classic shell honours the switches it has a map for and says which
  // it has not (lib/a11y-flags; it used to ignore them silently).
  setConsoleA11y({ ascii: a11y.ascii, reducedMotion: a11y.reducedMotion });
  // Title screen is the front door in EVERY mode (offline demo chat accepts
  // the first message too). Headless tests render <App/> without chatFirst,
  // so store defaults stay off for them.
  // exitOnCtrlC off: Ctrl+C interrupts the turn / clears the draft and only
  // a double press exits (Claude-Code parity; the keymap owns Ctrl+C).
  render(
    () => (
      <App
        forceOffline={boot.forceOffline}
        demoVisuals={boot.demoVisuals}
        chatFirst={true}
        fresh={boot.fresh}
      />
    ),
    {
      exitOnCtrlC: false,
      useMouse: a11y.mouse,
      // Multiline composer needs REAL Shift+Enter / Alt+Enter delivery — the
      // kitty keyboard protocol is what disambiguates them from plain Enter
      // (terminals without kitty support still get Ctrl+J as the fallback).
      useKittyKeyboard: { disambiguate: true, alternateKeys: true },
    },
  );
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
