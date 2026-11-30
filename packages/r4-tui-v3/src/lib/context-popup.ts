/** /context popup: a read-only snapshot, safe to request during a turn. */

import { getCompanionBridge } from "../bridge";
import type { ContextStatus } from "../bridge/rpc-types.gen";
import { rpc } from "../bridge/rpc";
import { setWorkspace, workspace } from "../stores";
import { isOfflineBackend } from "./console-mode";

export interface ContextPopupState {
  ownerTabId: string;
  loading: boolean;
  error: string;
  data: ContextStatus | null;
}

const OPEN_TIMEOUT_MS = 5_000;
let loadSeq = 0;

export { contextGauge, contextPartBar, requestParts } from "./context-popup-layout";

/** True only on the tab whose session owns the popup and its snapshot. */
export function contextPopupOpen(): boolean {
  const popup = workspace.contextPopup;
  return popup !== null && popup.ownerTabId === workspace.activeChatTabId;
}

function currentPopup(seq: number, ownerTabId: string): boolean {
  // A hidden owner still exists and may receive its result. Visibility gates
  // painting, not state delivery; otherwise tab-away/answer/tab-back leaves
  // the popup loading forever. A close or a newer popup still wins by seq/owner.
  return seq === loadSeq && workspace.contextPopup?.ownerTabId === ownerTabId;
}

function patchPopup(seq: number, ownerTabId: string, patch: Partial<ContextPopupState>): void {
  if (!currentPopup(seq, ownerTabId) || !workspace.contextPopup) return;
  setWorkspace("contextPopup", { ...workspace.contextPopup, ...patch });
}

async function loadContextPopup(seq: number, ownerTabId: string): Promise<void> {
  if (isOfflineBackend()) {
    patchPopup(seq, ownerTabId, { loading: false, error: "context details require a live companion" });
    return;
  }
  // Capture the owner's rail before awaiting: a tab switch must not redirect
  // this request or let its late answer repaint another session's popup.
  const bridge = getCompanionBridge(ownerTabId);
  try {
    const result = await rpc(bridge, "get_context", {}, OPEN_TIMEOUT_MS);
    patchPopup(seq, ownerTabId, { data: result.context, loading: false, error: "" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    patchPopup(seq, ownerTabId, { loading: false, error: `could not read context: ${message}` });
  }
}

/** Open immediately, then fill the snapshot without parking an active turn. */
export function openContextPopup(): Promise<void> {
  const ownerTabId = workspace.activeChatTabId;
  setWorkspace("contextPopup", { ownerTabId, loading: true, error: "", data: null });
  loadSeq += 1;
  return loadContextPopup(loadSeq, ownerTabId);
}

/** Refresh the visible popup; stale answers lose to a newer refresh/close. */
export function refreshContextPopup(): Promise<void> {
  const popup = workspace.contextPopup;
  if (!popup || !contextPopupOpen()) return Promise.resolve();
  loadSeq += 1;
  setWorkspace("contextPopup", { ...popup, loading: true, error: "" });
  return loadContextPopup(loadSeq, popup.ownerTabId);
}

export function closeContextPopup(): void {
  loadSeq += 1;
  setWorkspace("contextPopup", null);
}
