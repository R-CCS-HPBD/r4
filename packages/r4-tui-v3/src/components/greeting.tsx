/**
 * Boot greeting panel (V2/G2 wave).
 *
 * Framework-level greeting for the empty-chat state (shown ONLY while the
 * conversation has nothing beyond the startup seed message), NOT a splash —
 * the splash already handles launch-brand and self-dismisses. This is the
 * honest idling surface: four lines max, never new chrome, never a second
 * discovery surface (the canonical command index stays the palette).
 */

import { For, Show } from "solid-js";
import { activeTab, workspace } from "../stores";
import { palette } from "../themes";
import { SIGNED_OUT_STEP, firstSteps, greetingRows } from "../lib/first-steps";
import { isOfflineBackend } from "../lib/console-mode";
import { isSignedOut } from "../lib/identity-words";
import { useTerminalDims } from "../lib/terminal-dims";

const HEAD = "First steps: ";
/** Cells beside the head row: the chat frame, its padding and the scrollbar. */
const HEAD_CHROME = 5;

export function GreetingPanel() {
  // Until the first message is sent. It used to hide as soon as any second
  // row existed, and a live console always has one ("workspace ready"), so
  // only the demo start showed first steps (tui-classic-rubric-14).
  const show = () => !activeTab().chatMessages.some((m) => m.role === "user");
  const dims = useTerminalDims();
  // The head is one row: it takes the wording that fits it (it was cut
  // after "(demo: no" at 60 columns).
  const headRoom = () => dims().width - HEAD_CHROME - HEAD.length;
  // The demo adapter gets the steps that work on sample data.
  const demo = () => workspace.demoMode || isOfflineBackend();
  return (
    <Show when={show()}>
      <box
        marginTop={1}
        marginBottom={1}
        width="100%"
        flexDirection="column"
        paddingLeft={1}
        overflow="hidden"
      >
        <box height={1} overflow="hidden" marginBottom={1}>
          <text fg={palette.accent}>{HEAD}{firstSteps(demo(), headRoom())[0]}</text>
        </box>
        <For each={greetingRows(isSignedOut(activeTab().identityCredential), demo())}>
          {(row) => (
            <box width="100%" overflow="hidden">
              <text fg={row === SIGNED_OUT_STEP ? palette.statusWarn : palette.fgDim}>{row}</text>
            </box>
          )}
        </For>
      </box>
    </Show>
  );
}
