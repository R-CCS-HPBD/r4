/**
 * Plan card (plan mode confirmation), rendered inline above the composer.
 * ADR-104 D-1: accepting changes the session mode (autopilot, or chat where
 * each tool asks); the companion switches it and the badge follows.
 *
 * UX review 2026-12-30 (D1, rubric-01/-03): the card is a marked list that
 * shows every choice and its keys at every terminal size (lib/plan-card-
 * model lays it out; the card never shrinks), shows the plan's own text,
 * and is answered with ↑/↓ + Enter, Esc or a click: never by a letter,
 * because the composer under it stays live (components/chat-card-keys).
 */

import { For, Show, createEffect, createMemo, on, onCleanup } from "solid-js";
import { activeTab, workspace } from "../stores";
import { palette } from "../themes";
import { truncate } from "../lib/text";
import { cardLineWidth } from "../lib/card-width";
import { useTerminalDims } from "../lib/terminal-dims";
import {
  PLAN_ROWS,
  planCardLayout,
  planGuardHint,
  planModeHint,
  planLegend,
  planRowText,
  planTextRows,
  type PlanRow,
} from "../lib/plan-card-model";
import { answerPlanCard, planCardHidden, planCardShown, planHint, planSelected } from "./chat-card-keys";
import { Panel } from "../ui/Panel";

const ROW_COLOR: Record<PlanRow, () => string> = {
  ask: () => palette.statusOk,
  auto: () => palette.statusWarn,
  edit: () => palette.fg,
  keep: () => palette.fgDim,
};

/** The indent of the plan's own text inside the card. */
const PLAN_TEXT_INDENT = "  ";

/** The proposed plan: the tab's last assistant message (the bridge state
 * carries only the request). */
export function proposedPlanText(messages: ReadonlyArray<{ role: string; content: string }>): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]!.role === "assistant") return messages[i]!.content;
  }
  return "";
}

export function PlanCard() {
  const dims = useTerminalDims();
  const layout = createMemo(() => planCardLayout(dims().height));
  /** Text cells of one card row (chat column less borders and padding);
   * read from the live terminal width, so a resize lays the card out again. */
  const width = () => cardLineWidth(dims().width);
  /** The plan's text, wrapped to the cells left of its 2-cell indent. */
  const planRows = createMemo(() =>
    planTextRows(proposedPlanText(activeTab().chatMessages), width() - PLAN_TEXT_INDENT.length, layout().textRows),
  );
  /** With text in the composer the keys are the composer's: the key line
   * says so, and a guard hint about Enter no longer applies. */
  const draftEmpty = () => (activeTab().chatDraft ?? "").trim().length === 0;
  /** The key line is a hint (the guard's about Enter, or "mode not
   * changed" after Shift+Tab): both are about an empty composer. */
  const hinted = () => planHint() !== null && draftEmpty();
  const hintLine = () => (planHint() === "mode" ? planModeHint(width()) : planGuardHint(width()));
  const keyLine = () => (hinted() ? hintLine() : planLegend(width(), draftEmpty()));
  // A new card, a revised plan or another tab's card starts on the
  // narrowest row with a fresh guard.
  createEffect(on(() => [workspace.activeChatTabId, activeTab().planPendingRequest], planCardShown));
  onCleanup(planCardHidden);
  const line = (text: string, color: string) => (
    <box height={1} width="100%" overflow="hidden" flexShrink={0}>
      <text fg={color}>{truncate(text, width())}</text>
    </box>
  );
  return (
    <Panel
      flexDirection="column"
      accent={palette.accent}
      padding={layout().padding}
      paddingLeft={1}
      width="100%"
      overflow="hidden"
      flexShrink={0}
      marginBottom={layout().padding}
    >
      {line("Plan awaiting confirmation: nothing runs until you choose", palette.accent)}
      <Show when={layout().request && activeTab().planPendingRequest.trim().length > 0}>
        {line(`your request: ${activeTab().planPendingRequest.replace(/\s+/g, " ").trim()}`, palette.fgDim)}
      </Show>
      <For each={planRows()}>{(row) => line(`${PLAN_TEXT_INDENT}${row}`, palette.fg)}</For>
      <For each={PLAN_ROWS}>
        {(row) => (
          <box
            height={1}
            width="100%"
            overflow="hidden"
            flexShrink={0}
            backgroundColor={row === planSelected() ? palette.bgHover : undefined}
            onMouseDown={() => answerPlanCard(row)}
          >
            <text fg={ROW_COLOR[row]()}>
              {`${row === planSelected() ? ">" : " "} ${planRowText(row, width() - 2)}`}
            </text>
          </box>
        )}
      </For>
      {line(keyLine(), hinted() ? palette.statusWarn : palette.fgDim)}
    </Panel>
  );
}
