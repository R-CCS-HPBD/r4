import { noteComposerKey } from '@/lib/typing-clock';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { post, subscribe } from '@/lib/acp-bridge';
import { cancel, compactSession, mgmtCardQuery, restartAgent, sendMessage } from '@/lib/actions';
import { createExternalEditorRequest, isExternalEditorKey, nextExternalEditorDraft, reduceExternalEditorResult, type ExternalEditorDraft, type PendingExternalEditor } from '@/lib/external-editor';
import { filterSlashSuggestions, resolveMgmtVerb, slashNames, slashNoMatchText } from '@/lib/mgmt-slash';
import { escStep, rewindOfferKey } from '@/lib/esc-ladder';
import { blockedNoticeText, visibleNotice, type Notice } from '@/lib/composer-notice';
import { planSubmit, sendBlock, submitStep, type SendBlock } from '@/lib/send-gate';
import { composerHint, didYouMean, slashEnter, typedSlashName, unknownSlash, withSlashName } from '@/lib/slash-enter';
import type { MgmtCardKind } from '@/types/protocol';
import { useApp, useAppDispatch } from '@/state/store';
import { useChips, useMentions } from './composer-assist';
import { useAutoGrow, useChatModel, useEscArmed, useHostFocusRequest, useRestoredDraft, useSessionFigures } from './composer-hooks';
import { ComposerNotice, EditorChip, MentionPopup, ModelSelect, QuickCards, SendOrStop, SlashNoMatch, SlashPopup, UsageChip, type NoticeAction } from './composer-parts';

function placeholderFor(block: SendBlock | null, running: boolean, queueing: boolean): string {
  if (block) return block.placeholder;
  if (!running) return 'Ask the R4 agent…';
  return queueing ? 'Queue a message for after this reply…' : 'Waiting for the current reply…';
}

let mgmtRequestSeq = 0;
let externalEditorRequestSeq = 0;

export default function Composer() {
  const { currentId, history, transcripts, editorContext, extras, status, lastError } = useApp();
  const dispatch = useAppDispatch();
  const [text, setText] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const editorRequest = useRef<PendingExternalEditor | null>(null);
  const draftSnapshot = useRef<ExternalEditorDraft>({ text, sessionId: currentId, revision: 0 });
  draftSnapshot.current = nextExternalEditorDraft(draftSnapshot.current, text, currentId);
  useRestoredDraft(setText, textareaRef);
  useHostFocusRequest(textareaRef);
  // A3: navigation cursor into the shared history tape — null = free edit.
  const [histIndex, setHistIndex] = useState<number | null>(null);
  const model = useChatModel();
  const { running, usage: usageInfo, cost: costInfo } = useSessionFigures();
  // A2: slash autocomplete popup state; Esc dismisses until the text changes.
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  // D2: Enter completes a highlight only after the user moved it (↑/↓).
  const [slashMoved, setSlashMoved] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [escArmed, setEscArmed] = useEscArmed();
  const [rewindOffer, setRewindOffer] = useState(false);
  // Saving replaces only the draft that opened the editor; it never sends.
  useEffect(() => subscribe((event) => {
    if (event.type !== 'externalEditorResult') return;
    const result = reduceExternalEditorResult(editorRequest.current, draftSnapshot.current, event);
    editorRequest.current = result.pending;
    if (result.action.type === 'stale' || result.action.type === 'cancelled') return;
    if (result.action.type === 'error') {
      setNotice({ forText: draftSnapshot.current.text, text: `External editor failed: ${result.action.message}` });
      return;
    }
    setText(result.action.text);
    textareaRef.current?.focus();
  }), []);
  // VP-2b part 2: `@` mentions and paste chips (the console's rules).
  const chips = useChips();
  const mention = useMentions(text, setText, chips.trackMention);
  const queueing = extras.backend === 'bridge';
  // D3/D4: no agent, no send; the draft stays and the controls say why.
  const block = sendBlock(status);
  const shownNotice = visibleNotice(notice, text, block, slashMoved);

  const slashMatches = filterSlashSuggestions(text, extras.slashCatalog);
  function moveSlash(delta: number): void {
    setSlashMoved(true);
    setSlashIndex(Math.max(0, Math.min(slashMatches.length - 1, safeSlashIndex + delta)));
  }
  // A2: the slash popup owns ↑/↓/Tab/Enter/Esc while open.
  const SLASH_KEYS: Record<string, () => void> = {
    ArrowUp: () => moveSlash(-1),
    ArrowDown: () => moveSlash(1),
    Tab: () => completeSlash(safeSlashIndex),
    Enter: onSlashEnter,
    Escape: () => setSlashDismissed(true),
  };

  /** D2: Enter runs what is typed (an exact command), completes what the
   * user highlighted, and otherwise only offers the nearest name. A second
   * Enter on the same text sends it as typed. */
  function onSlashEnter(): void {
    const step = slashEnter(text, slashMatches, safeSlashIndex, slashMoved);
    if (step.kind === 'complete') return completeSlash(safeSlashIndex);
    if (step.kind === 'send' || shownNotice?.offer) return submit();
    setNotice({ forText: text, text: didYouMean(text, step.name), ...(typedSlashName(text) ? { offer: step.name } : {}) });
  }

  /** Tab on a "did you mean" line: the offered name, arguments kept. */
  function acceptOffer(): void {
    if (shownNotice?.offer) setText(withSlashName(text, shownNotice.offer));
  }

  /** A3 history navigation — same tape the console/TUI walk. Armed only while
   * the draft is empty or a nav is in flight. True when the key was used. */
  function historyKey(key: string): boolean {
    if (key === 'ArrowUp') return historyBack();
    return key === 'ArrowDown' && historyForward();
  }

  function historyBack(): boolean {
    if ((text !== '' && histIndex === null) || history.length === 0) return false;
    const next = histIndex === null ? history.length - 1 : Math.max(0, histIndex - 1);
    setHistIndex(next);
    setText(history[next] ?? '');
    return true;
  }

  function historyForward(): boolean {
    if (histIndex === null) return false;
    const next = histIndex + 1;
    const past = next >= history.length;
    setHistIndex(past ? null : next);
    setText(past ? '' : history[next] ?? '');
    return true;
  }

  /** The composer's keys: popups first, then the Esc ladder, history, send. */
  function onComposerKey(e: React.KeyboardEvent<HTMLTextAreaElement>): void {
    noteComposerKey(e.key);
    if (mention.onKeyDown(e)) return;
    const action = keyAction(e);
    if (!action) return;
    e.preventDefault();
    action();
  }

  /** What a key does here, or null to let the textarea have it. */
  function keyAction(e: React.KeyboardEvent<HTMLTextAreaElement>): (() => void) | null {
    if (isExternalEditorKey(e)) return openExternalEditor;
    if (rewindOffer) return rewindOfferAction(e);
    const popup = popupKey(e.key);
    if (popup) return popup;
    if (e.key === 'Escape') return onEscape;
    if (historyKey(e.key)) return () => undefined;
    return e.key === 'Enter' && !e.shiftKey ? submit : null;
  }

  function openExternalEditor(): void {
    const request = createExternalEditorRequest(++externalEditorRequestSeq, draftSnapshot.current);
    editorRequest.current = request.pending;
    post(request.message);
  }

  /** The slash popup's keys while it is open; Tab on a "did you mean" line. */
  function popupKey(key: string): (() => void) | undefined {
    if (slashOpen) return SLASH_KEYS[key];
    return key === 'Tab' && shownNotice?.offer ? acceptOffer : undefined;
  }

  /** D5: while the rewind question shows, only Enter rewinds; Esc cancels;
   * any other key withdraws the question and is typed as usual. */
  function rewindOfferAction(e: React.KeyboardEvent<HTMLTextAreaElement>): (() => void) | null {
    const answer = rewindOfferKey(e.key, e.shiftKey);
    if (answer === 'rewind') return confirmRewind;
    setRewindOffer(false);
    return answer === 'cancel' ? () => undefined : null;
  }

  function confirmRewind(): void {
    setRewindOffer(false);
    sendMessage('/rewind', currentId);
  }

  // VP-2d: the Esc ladder (stop a reply; Esc Esc on an empty composer asks
  // whether to rewind — it never sends `/rewind` by itself).
  const escArmedAt = useRef(0);
  function onEscape(): void {
    const canRewind = queueing && !block && Boolean(currentId);
    const step = escStep({ running, empty: !text.trim(), canRewind, armedAt: escArmedAt.current, now: Date.now() });
    escArmedAt.current = step.armedAt;
    setEscArmed(step.action === 'arm');
    if (step.action === 'stop') cancel(currentId);
    else if (step.action === 'offer-rewind') setRewindOffer(true);
  }
  const slashLive = !slashDismissed && !block;
  const slashOpen = slashLive && slashMatches.length > 0;
  const slashNone = slashLive ? slashNoMatchText(text, slashMatches.length, extras.backend, Boolean(shownNotice)) : '';
  const safeSlashIndex = Math.min(slashIndex, Math.max(0, slashMatches.length - 1));

  // A2: completion only — mgmt verbs need a sub-verb, locals just complete.
  function completeSlash(index: number): void {
    const chosen = slashMatches[index];
    if (!chosen) return;
    setText(chosen.runs === 'mgmt' ? `/${chosen.name} ` : `/${chosen.name}`);
    setSlashIndex(0);
    setSlashMoved(false);
    textareaRef.current?.focus();
  }

  function clearDraft(next = ''): void {
    setText(next);
    setHistIndex(null);
    textareaRef.current?.focus();
  }

  /** C4: /undo without the bridge — the prompt text back, and the transcript
   * cut on screen only (ACP keeps its history). */
  function undoOnScreen(sessionId: string): void {
    const entries = transcripts[sessionId] ?? [];
    const prompts = entries.filter((entry) => entry.kind === 'msg' && entry.role === 'You');
    const cutFrom = entries.lastIndexOf(prompts[prompts.length - 1]);
    if (cutFrom >= 0) dispatch({ type: 'ui/discardFrom', sessionId, index: cutFrom });
    clearDraft(entries[cutFrom]?.text ?? '');
  }

  /** Lines this view answers itself; false = the line is a message. */
  function runLocal(body: string, sessionId: string): boolean {
    // On the bridge the host cuts the session's own history as well.
    if (body === '/undo' && !queueing) {
      undoOnScreen(sessionId);
      return true;
    }
    // C4: /compact — on-demand conversation compaction.
    if (body.startsWith('/compact')) {
      const arg = body.slice('/compact'.length).trim();
      compactSession(sessionId, arg ? Math.max(1, Math.floor(Number(arg)) || 6) : undefined);
      clearDraft();
      return true;
    }
    // M5: management slash verbs run through the query path, never into the
    // model's context; the card answer lands in the transcript.
    const verb = resolveMgmtVerb(body);
    if (!verb) return false;
    queryCard(sessionId, verb.kind, verb.arg);
    clearDraft();
    return true;
  }

  function queryCard(sessionId: string, kind: MgmtCardKind, arg?: string): void {
    const requestId = `mgmt-${Date.now()}-${++mgmtRequestSeq}`;
    dispatch({ type: 'ui/mgmtCardQueued', requestId, sessionId, kind, at: new Date().toISOString() });
    mgmtCardQuery(requestId, sessionId, kind, arg);
  }

  /** D2: a slash line whose name the bridge's catalog nearly has is not sent
   * on the first Enter: the nearest name is offered and the text stays. */
  function offerNearest(body: string): boolean {
    if (!queueing || extras.slashCatalog.length === 0 || shownNotice?.offer) return false;
    const nearest = unknownSlash(body, slashNames(extras.slashCatalog));
    if (!nearest) return false;
    setNotice({ forText: text, text: didYouMean(body, nearest), offer: nearest });
    return true;
  }

  function submit(): void {
    const body = text.trim();
    const step = submitStep(body, running, queueing, status);
    // D3: nothing typed is lost — no agent, so the draft stays where it is
    // and the line under it says so (F-16: nothing is posted until ready).
    if (step === 'notice') return setNotice({ forText: text, text: planSubmit(status).notice ?? '', blocked: true });
    if (step !== 'send') return;
    if (offerNearest(body)) return;
    if (currentId && runLocal(body, currentId)) return;
    sendMessage(chips.expandForSend(body), currentId, model.selected || undefined);
    clearDraft();
  }

  function summon(kind: MgmtCardKind, arg?: string): void {
    if (!currentId || running || block) return;
    queryCard(currentId, kind, arg);
  }

  /** D6: Restart from the notice answers on the notice: "Starting…" now,
   * then either the agent is back (the line goes) or "Still not running"
   * with the cause the host gave. */
  function restartFromNotice(): void {
    if (shownNotice) setNotice({ ...shownNotice, restarted: true });
    restartAgent(dispatch);
    // The button leaves the line while the agent starts: the keyboard's
    // place goes back to the draft, not to nowhere.
    textareaRef.current?.focus();
  }

  function noticeText(shown: Notice): string {
    return shown.blocked ? blockedNoticeText(status, lastError, Boolean(shown.restarted)) : shown.text;
  }

  function noticeActions(): NoticeAction[] {
    if (shownNotice?.blocked) return block?.restart ? [{ label: 'Restart agent', title: 'Start the agent process again', run: restartFromNotice }] : [];
    const offer = shownNotice?.offer;
    return offer ? [{ label: `Use /${offer}`, title: `Replace the command with /${offer}`, run: acceptOffer }] : [];
  }

  function hint(): string {
    const slash = slashOpen ? slashEnter(text, slashMatches, safeSlashIndex, slashMoved) : null;
    return composerHint({ blocked: Boolean(block), blockedHint: block?.hint, running, queueing, slash, offered: Boolean(shownNotice?.offer), escArmed, rewindOffer }, text);
  }

  function onDraftChange(next: string): void {
    setText(chips.onEdit(text, next));
    setHistIndex(null);
    setSlashDismissed(false);
    setSlashMoved(false);
    setSlashIndex(0);
  }

  /** The line under the textarea: the rewind question, or why nothing was sent. */
  function noticeRow(): ReactElement | null {
    if (rewindOffer) {
      const actions = [
        { label: 'Rewind…', title: 'Choose the message to go back to', run: confirmRewind },
        { label: 'Cancel', run: () => setRewindOffer(false) },
      ];
      return <ComposerNotice text="Rewind the conversation to an earlier message? Enter rewinds · Esc cancels" actions={actions} />;
    }
    return shownNotice ? <ComposerNotice text={noticeText(shownNotice)} actions={noticeActions()} inFooter={Boolean(shownNotice.blocked)} /> : null;
  }

  useAutoGrow(textareaRef, text);

  // Focus the composer when the viewed session changes (new chat / switch).
  useEffect(() => {
    textareaRef.current?.focus();
  }, [currentId]);

  return (
    <div className="r4-composer">
      <ModelSelect model={model} blocked={block?.reason ?? null} />

      {/* D5: the file open in the editor (shown, not sent; × hides it). */}
      <EditorChip chip={editorContext} />
      {/* VP-2b part 2: `@` file mentions (↑↓, Tab/Enter inserts, Esc closes). */}
      {mention.open ? <MentionPopup items={mention.items} index={mention.index} onPick={mention.accept} /> : null}
      {/* A2: slash autocomplete popup, bounded and scrolling (D7). */}
      {slashOpen ? <SlashPopup items={slashMatches} index={safeSlashIndex} onPick={completeSlash} /> : null}
      <SlashNoMatch text={slashNone} />
      <div className="r4-composer-row r4-composer-input">
        <textarea
          ref={textareaRef}
          className="r4-textarea r4-textarea-autogrow"
          rows={2}
          value={text}
          placeholder={placeholderFor(block, running, queueing)}
          title={block?.reason}
          onChange={(e) => onDraftChange(e.target.value)}
          onPaste={(e) => chips.onPaste(e, text, setText)}
          onKeyDown={onComposerKey}
        />
      </div>
      {noticeRow()}

      <QuickCards blocked={block?.reason ?? null} onSummon={summon} />

      <div className="r4-composer-row r4-composer-actions">
        <span className="r4-hint">{hint()}</span>
        <UsageChip cost={costInfo} usage={usageInfo} />
        <SendOrStop running={running} canSend={submitStep(text.trim(), running, queueing, status) !== 'nothing'} blocked={block?.reason ?? null} onSend={submit} onStop={() => cancel(currentId)} />
      </div>
    </div>
  );
}
