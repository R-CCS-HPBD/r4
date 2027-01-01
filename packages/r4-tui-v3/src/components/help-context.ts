/**
 * Where help was opened (UX review 2026-12-30, tui-classic-rubric-24): the
 * help overlay's "On this screen" rows depend on it. Read from the stores
 * once, when the overlay mounts.
 */

import { activeTab, workspace } from "../stores";
import type { SessionRecord } from "../types";
import type { ComposerHintState } from "../lib/composer-hints";
import type { HelpCard, HelpContext } from "../lib/help-rows";
import { escStopKeys } from "../lib/esc-interrupt";
import { PANE_TITLES } from "../lib/pane-title";
import { infraAvailableActionsLine } from "../lib/space-shortcuts";
import { WORK_KEY_HINTS } from "../routes/work";
import { sessionFooterHints } from "../routes/sessions";
import { planCardWaiting } from "./chat-card-keys";

/** The card that waits for an answer in the active tab, if any. */
export function waitingCard(): HelpCard | null {
  const tab = activeTab();
  if (tab.toolApproval) return "approval";
  if (tab.askUser) return "question";
  return planCardWaiting() ? "plan" : null;
}

/** What the message box can do right now: picks the key-hint row and the
 * help's first section. */
export function composerHintState(draft: string, shellMode: boolean): ComposerHintState {
  if (waitingCard()) return "card";
  if (shellMode) return "shell";
  if (activeTab().chatStreaming) return "streaming";
  return draft.trim().length > 0 ? "draft" : "idle";
}

/** A local session row: its footer names the keys of the Sessions pane. */
const PLAIN_SESSION = { id: "", name: "", model: "", created_at: "", updated_at: "", venue: "local" } as SessionRecord;

/** A part of the Infrastructure pane's action line that names a key
 * ("[s] stop", "Tab → Jobs"), not the selected row's state ("Endpoint",
 * "ready"). */
const NAMES_A_KEY = /^(\[[^\]]+\]|Tab\b)/;

/** The Infrastructure pane's keys for help: its action line without the
 * selected row's kind and state, which help listed as keys. With no row
 * selected the line is a sentence and stays whole. */
export function infraKeyHints(line: string): string[] {
  const keys = line.split(" · ").filter((part) => NAMES_A_KEY.test(part));
  return keys.length > 0 ? ["↑↓ selects", ...keys] : [line];
}

/** The open pane's own key hints, where the pane publishes them. */
const PANE_HINTS: Record<string, () => readonly string[]> = {
  work: () => WORK_KEY_HINTS,
  infrastructure: () => infraKeyHints(infraAvailableActionsLine()),
  sessions: () => sessionFooterHints(PLAIN_SESSION).filter((hint) => hint !== "Tab in"),
};

export function currentHelpContext(newlineKeys?: string): HelpContext {
  const draft = activeTab().chatDraft ?? "";
  const view = workspace.paneView;
  return {
    state: composerHintState(draft, draft.startsWith("!")),
    card: waitingCard(),
    pane: view ? (PANE_TITLES[view] ?? view) : null,
    paneFocused: view !== null && workspace.paneFocus,
    paneHints: view ? (PANE_HINTS[view]?.() ?? []) : [],
    newlineKeys,
    stopKeys: escStopKeys(),
  };
}
