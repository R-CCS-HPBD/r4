/**
 * The composer's small hooks: the session figures it shows, the chat model,
 * a draft handed back by the host, the "Esc again" window and the textarea's
 * growth. Split out so the composer itself stays a short read.
 */
import { emptyModelReason } from '@/lib/status-text';
import { useEffect, useState, type RefObject } from 'react';
import { onHostFocusRequest } from '@/lib/acp-bridge';
import { setModel } from '@/lib/actions';
import { ESC_DOUBLE_MS } from '@/lib/esc-ladder';
import { draftIsForView } from '@/lib/send-gate';
import { useApp, useCurrentSession } from '@/state/store';
import type { EndpointOption } from '@/types/protocol';

/** Max auto-growth height for the composer textarea (px). */
const TEXTAREA_MAX_HEIGHT = 170;

/** The run state and usage figures of the session on screen. */
export function useSessionFigures() {
  const { currentId, runStates, usage, costs } = useApp();
  if (!currentId) return { running: false, usage: undefined, cost: undefined };
  return { running: runStates[currentId] === 'running', usage: usage[currentId], cost: costs[currentId] };
}

/** Keep a session's model selectable even if its endpoint is no longer ready. */
function withSelected(endpoints: EndpointOption[], selected: string): EndpointOption[] {
  if (!selected || endpoints.some((e) => e.id === selected)) return endpoints;
  return [...endpoints, { id: selected, label: `${selected} (offline)`, status: 'unknown' }];
}

export interface ChatModel {
  selected: string;
  options: EndpointOption[];
  change: (value: string) => void;
  /** Why the list has no model ("" when it has one): loading, signed out, none started. */
  emptyReason: string;
}

/** The chat's model: the session's, or the one chosen before the first
 * message. Auto-picks the first available model so a chat never goes out
 * without one (the agent would answer "No model selected"). */
export function useChatModel(): ChatModel {
  const { currentId, endpoints, connected, extras } = useApp();
  const session = useCurrentSession();
  const [pending, setPending] = useState('');
  const selected = currentId ? (session?.model ?? '') : pending;
  const options = withSelected(endpoints, selected);
  function change(value: string): void {
    if (currentId) setModel(currentId, value || undefined);
    else setPending(value);
  }
  const first = options[0]?.id ?? '';
  useEffect(() => {
    if (!selected && first) change(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first, selected]);
  const emptyReason = options.length === 0 ? emptyModelReason(extras.inventoryLoaded, connected, extras.platform, extras.reauth) : '';
  return { selected, options, change, emptyReason };
}

/**
 * VP-2: a turn refused before it ran hands its text back; only into an empty
 * composer, never over a new draft. VP-2b: Edit on a message (`force`)
 * replaces the draft on purpose. D3: a send that failed before a session
 * existed names none, and is taken by the view that is open.
 */
export function useRestoredDraft(setText: (update: (draft: string) => string) => void, textarea: RefObject<HTMLTextAreaElement | null>): void {
  const { asks, currentId } = useApp();
  const restored = asks.restoreDraft;
  useEffect(() => {
    if (!restored || !draftIsForView(restored, currentId)) return;
    setText((draft) => (draft.trim() && !restored.force ? draft : restored.text));
    if (restored.force) textarea.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restored?.seq]);
}

/** R4: Focus Agent / Cmd+Escape (host message `focusComposer`): the caret
 * goes to the composer, so what is typed next goes to the R4 agent. */
export function useHostFocusRequest(textarea: RefObject<HTMLTextAreaElement | null>): void {
  useEffect(
    () => onHostFocusRequest(() => textarea.current?.focus()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
}

/** True for the double-press window after one Esc armed the rewind offer:
 * the "Esc again" hint is shown only while it is true. */
export function useEscArmed(): [boolean, (armed: boolean) => void] {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return undefined;
    const timer = setTimeout(() => setArmed(false), ESC_DOUBLE_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  return [armed, setArmed];
}

/** Auto-grow the textarea up to a cap, then let it scroll. Runs on every
 * keystroke and after submit (text cleared → back to its rows). */
export function useAutoGrow(textarea: RefObject<HTMLTextAreaElement | null>, text: string): void {
  useEffect(() => {
    const el = textarea.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, TEXTAREA_MAX_HEIGHT)}px`;
  }, [text, textarea]);
}
