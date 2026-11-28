/**
 * The entry point of shell2 (`r4 console --shell next`, `R4_TUI_SHELL=next`;
 * UI overhaul plan 2026-11-24, UI-D1). `src/cli.tsx` imports this module
 * only when that shell was asked for.
 */

import { render, useRenderer } from "@opentui/solid";
import { onCleanup } from "solid-js";
import { CompanionBridgeClient } from "../bridge/jsonl-client";
import { Shell2App } from "./app";
import { type TitleWriter, createTitleWriter } from "./sessions/index";
import { setActiveA11y } from "./settings/active";
import { type A11ySettings, DEFAULT_A11Y } from "./settings/types";
import { BOOT_SID, type SessionRuntime } from "./state/runtime";

export { Shell2App } from "./app";
export { resolveShell } from "./state/flag";

export interface Shell2Boot {
  /** `R4_TUI_BACKEND=offline` or `--demo`: start with no bridge. */
  forceOffline: boolean;
  /** Lane UX-S7: no colour, ASCII glyphs, reduced motion, mouse off.
   * Default: `DEFAULT_A11Y`. */
  a11y?: A11ySettings;
}

/** Signals that end the console, with the shell's exit code for each
 * (the list of src/lib/exit-cleanup.ts, which imports the classic bridge
 * index and so cannot be imported here). */
const EXIT_SIGNALS: ReadonlyArray<[NodeJS.Signals, number]> = [
  ["SIGINT", 130],
  ["SIGTERM", 143],
  ["SIGHUP", 129],
];

/** The task poll (lane UX-S4): team-ups, loops and runs are server-owned,
 * so the Tasks list is rebuilt from the stores on launch and kept fresh. */
const TASK_POLL_MS = 5_000;

/** The terminal title (`r4 ? needs you`), only on a terminal. */
function terminalTitle(): TitleWriter | undefined {
  if (!process.stdout.isTTY) return undefined;
  return createTitleWriter((data) => void process.stdout.write(data));
}

function Root(props: Shell2Boot) {
  const renderer = useRenderer();
  const title = terminalTitle();
  let runtime: SessionRuntime | null = null;
  let exiting = false;

  /** Stop the bridge, then give the terminal back, then exit: a quit that
   * skips the renderer leaves the user's shell in raw mode. */
  const exit = async (code: number): Promise<void> => {
    if (exiting) return;
    exiting = true;
    try {
      await runtime?.shutdown();
    } catch {
      // the terminal is restored whatever the bridge does
    }
    title?.reset();
    renderer.destroy();
    process.exit(code);
  };

  const handlers = EXIT_SIGNALS.map(([signal, code]) => [signal, () => void exit(code)] as const);
  for (const [signal, handler] of handlers) process.on(signal, handler);
  onCleanup(() => {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  });

  // A restarted bridge initializes into the session on screen.
  const resumeId = (): string => (runtime && runtime.sessionId !== BOOT_SID ? runtime.sessionId : "");
  const bridge = props.forceOffline ? null : new CompanionBridgeClient({ initialSessionId: resumeId });
  return (
    <Shell2App bridge={bridge} onQuit={() => void exit(0)} onRuntime={(made) => (runtime = made)} taskPollMs={TASK_POLL_MS} title={title} />
  );
}

export function startShell2(boot: Shell2Boot): void {
  const a11y = boot.a11y ?? DEFAULT_A11Y;
  // Read at paint time by the thread styles and the screen (settings/active.ts).
  setActiveA11y(a11y);
  void render(() => <Root forceOffline={boot.forceOffline} />, {
    // `mouse: off` (--no-mouse, R4_TUI_MOUSE=off): native terminal selection.
    useMouse: a11y.mouse,
    // Ctrl+C clears the draft and only a second press quits (the nav store owns it).
    exitOnCtrlC: false,
    useKittyKeyboard: { disambiguate: true, alternateKeys: true },
  });
}
