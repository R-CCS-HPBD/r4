/**
 * What a pane says about the action just started in it: the question a
 * destructive action asks (lib/confirm-action.ts), then its progress and
 * outcome (lib/backend-outcome.ts). Wrapped to the pane's width, never
 * cut: the question names the object in full and both answers (UX review
 * 2026-12-30, decisions D5 and D7).
 */

import { For, Show, createMemo } from "solid-js";
import { workspace } from "../stores";
import { palette } from "../themes";
import { confirmText, pendingPaneConfirm } from "../lib/confirm-action";
import { wrapText } from "../lib/text";

const FEEDBACK_MAX_ROWS = 8;

/** The rows to show for `cols` columns: the pending question first. */
export function paneFeedbackRows(cols: number): string[] {
  const pending = pendingPaneConfirm();
  const text = pending ? confirmText(pending) : (workspace.spaceFeedback ?? "");
  return text ? wrapText(text, Math.max(12, cols), FEEDBACK_MAX_ROWS) : [];
}

export function PaneFeedback(props: { cols: number }) {
  const rows = createMemo(() => paneFeedbackRows(props.cols));
  const fg = () => (pendingPaneConfirm() ? palette.accent : palette.statusWarn);
  return (
    <Show when={rows().length > 0}>
      <box flexDirection="column" flexShrink={0} width="100%">
        <For each={rows()}>
          {(row) => (
            <box height={1} width="100%" overflow="hidden">
              <text fg={fg()}>{row}</text>
            </box>
          )}
        </For>
      </box>
    </Show>
  );
}
