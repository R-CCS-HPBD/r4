/** Pure state for editing a composer draft in the native editor. */

export interface ExternalEditorDraft {
  text: string;
  sessionId?: string;
  revision: number;
}

export interface PendingExternalEditor {
  requestId: number;
  text: string;
  sessionId?: string;
  revision: number;
}

export interface ExternalEditorRequestMessage {
  type: 'openExternalEditor';
  requestId: number;
  text: string;
  sessionId?: string;
}

export interface ExternalEditorResult {
  requestId: number;
  sessionId?: string;
  text?: string;
  cancelled?: boolean;
  error?: string;
}

export type ExternalEditorAction =
  | { type: 'stale' }
  | { type: 'saved'; text: string }
  | { type: 'cancelled' }
  | { type: 'error'; message: string };

export interface ExternalEditorResultState {
  pending: PendingExternalEditor | null;
  action: ExternalEditorAction;
}

/** Advance the revision for every actual draft/session change, including an
 * edit that later returns to the same text. */
export function nextExternalEditorDraft(
  previous: ExternalEditorDraft,
  text: string,
  sessionId: string | undefined,
): ExternalEditorDraft {
  if (previous.text === text && previous.sessionId === sessionId) return previous;
  return { text, sessionId, revision: previous.revision + 1 };
}

/** Ctrl+E, without the modified gestures used by other editor commands. */
export function isExternalEditorKey(event: {
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  key: string;
}): boolean {
  return event.ctrlKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'e';
}

/** Snapshot the complete draft and its revision when the editor opens. */
export function createExternalEditorRequest(
  requestId: number,
  draft: ExternalEditorDraft,
): { pending: PendingExternalEditor; message: ExternalEditorRequestMessage } {
  const sessionId = draft.sessionId || undefined;
  return {
    pending: { requestId, text: draft.text, sessionId, revision: draft.revision },
    message: {
      type: 'openExternalEditor', requestId, text: draft.text, ...(sessionId ? { sessionId } : {}),
    },
  };
}

function resultMatchesRequest(
  pending: PendingExternalEditor | null,
  draft: ExternalEditorDraft,
  result: ExternalEditorResult,
): pending is PendingExternalEditor {
  return pending !== null
    && pending.requestId === result.requestId
    && pending.sessionId === (draft.sessionId || undefined)
    && pending.sessionId === result.sessionId;
}

/** Only the latest request for the untouched draft can change the composer. */
export function reduceExternalEditorResult(
  pending: PendingExternalEditor | null,
  draft: ExternalEditorDraft,
  result: ExternalEditorResult,
): ExternalEditorResultState {
  if (!resultMatchesRequest(pending, draft, result)) return { pending, action: { type: 'stale' } };
  if (draft.revision !== pending.revision || draft.text !== pending.text) {
    return { pending: null, action: { type: 'stale' } };
  }
  if (result.error !== undefined) {
    return { pending: null, action: { type: 'error', message: result.error } };
  }
  if (result.cancelled) return { pending: null, action: { type: 'cancelled' } };
  if (typeof result.text === 'string') {
    return { pending: null, action: { type: 'saved', text: result.text } };
  }
  return { pending: null, action: { type: 'cancelled' } };
}
