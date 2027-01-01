/**
 * The console's inline cards for the bridge backend (ADR-103 VP-2): tool
 * approval (with the server-computed diff), agent question, plan
 * confirmation.
 *
 * Review 2026-12-30, decision D1 (lib/ask-keys.ts holds the rules): a card
 * is never answered by text meant for the composer, a standing grant is
 * never the preselected choice nor one letter away, every key is named on
 * the card, the card shows what it asks about, and an unassigned key gets a
 * visible line instead of silence.
 */

import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { useApp, useAppDispatch } from '@/state/store';
import { post } from '@/lib/acp-bridge';
import {
  APPROVAL_KEYS,
  PLAN_KEYS,
  PLAN_KEYS_BOTH,
  QUESTION_KEYS,
  approvalKeys,
  askKey,
  askStateLines,
  cardLine,
  guardKey,
  isPrintable,
  keyboardPlace,
  questionKey,
  startGuard,
  wasTyping,
  type AskKeyResult,
  type AskKeySpec,
  type ApprovalChoice,
  type CardLine,
  type KeyboardPlace,
  type PlanChoice,
  type QuestionKeyStep,
  type TypingGuard,
} from '@/lib/ask-keys';
import { PLAN_LATEST_TEXT, askBody, commandPreview, earlierPlanLabel, earlierPlanOpen, hasPlainLabel, toolLabel } from '@/lib/ask-text';
import { composerBox } from '@/lib/composer-box';
import { lastComposerKeyAt } from '@/lib/typing-clock';
import type { ApprovalAsk, ApprovalDecision, PlanAction } from '@/types/protocol';
import { openAsks, type PlanAsk, type QuestionAsk } from '@/state/asks';
import { MarkdownContent } from './MessageBubble';

interface ChoiceLabel {
  long: string;
  /** Shown instead of `long` in a narrow view; the key is never dropped. */
  short: string;
  keys: string;
}

const DECISION_LABEL: Record<ApprovalDecision, ChoiceLabel> = {
  once: { long: 'Allow once', short: 'Once', keys: 'y' },
  always: { long: 'Always this session', short: 'Always', keys: 'a, Enter' },
  reject: { long: 'Reject', short: 'Reject', keys: 'n' },
};

const PLAN_LABEL: Record<PlanAction, ChoiceLabel> = {
  execute_ask: { long: 'Run, ask for each tool', short: 'Run, ask each', keys: 'm' },
  keep_planning: { long: 'Keep planning', short: 'Keep planning', keys: 'n' },
  execute_auto: { long: 'Run and auto-approve every tool', short: 'Run, auto-approve', keys: 'a, Enter' },
};

/** The narrow choice first; the standing grant last and never primary. */
const PLAN_ORDER: PlanAction[] = ['execute_ask', 'keep_planning', 'execute_auto'];

function DiffBlock({ diff }: { diff: string }) {
  return (
    <pre className="r4-ask-diff">
      {diff.split('\n').map((line, i) => (
        <div key={i} className={line.startsWith('+') ? 'r4-diff-add' : line.startsWith('-') ? 'r4-diff-del' : undefined}>
          {line || ' '}
        </div>
      ))}
    </pre>
  );
}

function focusInCards(): boolean {
  return Boolean(document.activeElement?.closest('.r4-ask-stack'));
}

/** Focus the card when it appears, unless the user is typing (`stoodBack`
 * is then called) or is already on another card. */
function useCardFocus(ref: RefObject<HTMLElement | null>, stoodBack: () => void): void {
  useEffect(() => {
    if (focusInCards()) return;
    if (wasTyping(Date.now(), lastComposerKeyAt())) stoodBack();
    else ref.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

interface FocusSeen {
  inCard: boolean;
  first: boolean;
}

/** Where focus is, read from the document, as the card holding `anchor` sees it. */
function readFocus(card: HTMLElement): FocusSeen {
  return { inCard: card.contains(document.activeElement), first: card.previousElementSibling === null };
}

/**
 * Where the keyboard is for the card that holds `anchor`, kept true as focus
 * moves (review 2026-12-30, repair round 2: the key line used to stay
 * "Enter or y: allow once" after the message box was clicked, where Enter
 * sends a message). While a pointer is pressed on the card nothing changes:
 * the line must not re-flow the card under the pointer before the click lands.
 */
function useKeyboardPlace(anchor: RefObject<HTMLElement | null>): [KeyboardPlace, (typing: boolean) => void] {
  // Until the document is read the card is taken to have the keyboard (it asks for it on mount).
  const [seen, setSeen] = useState<FocusSeen>({ inCard: true, first: true });
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const card = anchor.current?.closest<HTMLElement>('.r4-ask-card');
    if (!card) return undefined;
    let pressing = false;
    const sync = () => {
      if (pressing) return;
      const now = readFocus(card);
      setSeen((was) => (was.inCard === now.inCard && was.first === now.first ? was : now));
      if (now.inCard) setTyping(false);
    };
    const soon = () => window.setTimeout(sync, 0);
    const down = (event: PointerEvent) => {
      pressing = card.contains(event.target as Node);
    };
    const up = () => {
      pressing = false;
      soon();
    };
    const listeners: [string, EventListener][] = [['focusin', sync], ['focusout', soon], ['pointerdown', down as EventListener], ['pointerup', up], ['pointercancel', up]];
    for (const [name, listener] of listeners) document.addEventListener(name, listener, true);
    sync();
    return () => {
      for (const [name, listener] of listeners) document.removeEventListener(name, listener, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return [keyboardPlace({ ...seen, typing }), setTyping];
}

/** The typing guard of one card, started when it first renders. */
function useGuard(): (now: number) => boolean {
  const guard = useRef<TypingGuard | null>(null);
  if (guard.current === null) guard.current = startGuard(Date.now(), lastComposerKeyAt());
  return (now) => {
    const { guarded, next } = guardKey(guard.current!, now);
    guard.current = next;
    return guarded;
  };
}

function keyName(key: string): string {
  return key === ' ' ? 'Space' : key;
}

interface ChoiceCard<T extends string> {
  ref: RefObject<HTMLDivElement | null>;
  selected: T;
  line: CardLine;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}

/** Keys, selection and the state line of an approval or plan card. */
function useChoiceCard<T extends ApprovalChoice | PlanChoice>(spec: AskKeySpec<T>, available: readonly T[], keys: CardLine, answer: (option: T) => void): ChoiceCard<T> {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setTyping] = useKeyboardPlace(ref);
  useCardFocus(ref, () => setTyping(true));
  const guarded = useGuard();
  const [selected, setSelected] = useState<T>(spec.preselected);
  // What the last key that was not taken was: an early one, or one with no
  // meaning (kept as the key, so the line is built from the selection as it stands).
  const [tooSoon, setTooSoon] = useState(false);
  const [missed, setMissed] = useState<string | null>(null);

  /** A typing key goes on to the composer; any other early key is named as not taken. */
  const typing = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!isPrintable(event.key)) {
      event.preventDefault();
      setTooSoon(true);
      return;
    }
    setTyping(true);
    composerBox()?.focus();
  };
  const act = (result: AskKeyResult<T>, event: KeyboardEvent<HTMLDivElement>) => {
    if (result.kind === 'pass') return;
    if (result.kind === 'typing') return typing(event);
    event.preventDefault();
    if (result.kind === 'answer') return answer(result.option);
    if (result.kind === 'select') setSelected(result.option);
    setTooSoon(false);
    setMissed(result.kind === 'hint' ? keyName(event.key) : null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // A focused button answers by itself on Enter / Space.
    const onButton = event.target !== event.currentTarget && (event.key === 'Enter' || event.key === ' ');
    if (onButton) return;
    const input = { key: event.key, modified: event.ctrlKey || event.metaKey || event.altKey, guarded: guarded(Date.now()), selected, available };
    act(askKey(spec, input), event);
  };
  // A card that gets the keyboard back names its keys again, not a key missed before.
  useEffect(() => {
    if (place === 'here') return;
    setTooSoon(false);
    setMissed(null);
  }, [place]);
  const line = cardLine(place, tooSoon, askStateLines(keys, selected, missed));
  return { ref, selected, line, onKeyDown };
}

function ChoiceButton({ label, selected, primary, onClick }: { label: ChoiceLabel; selected: boolean; primary: boolean; onClick: () => void }) {
  const classes = ['r4-btn', primary ? 'r4-btn-primary' : '', selected ? 'r4-ask-selected' : ''].filter(Boolean).join(' ');
  return (
    <button type="button" className={classes} aria-pressed={selected} aria-label={`${label.long} (${label.keys})`} onClick={onClick}>
      <span className="r4-ask-mark" aria-hidden="true">{selected ? '▸ ' : ''}</span>
      <span className="r4-ask-long">{label.long}</span>
      <span className="r4-ask-short">{label.short}</span> <span className="r4-ask-key">({label.keys})</span>
    </button>
  );
}

/** The exact text to approve: line breaks kept, in the editor font. */
function CommandBlock({ id, command }: { id: string; command: string }) {
  const [expanded, setExpanded] = useState(false);
  const shown = commandPreview(command, expanded);
  // The button goes away once pressed: the keyboard stays on its card.
  const showAll = (event: MouseEvent<HTMLButtonElement>) => {
    event.currentTarget.closest<HTMLElement>('.r4-ask-card')?.focus();
    setExpanded(true);
  };
  return (
    <>
      <pre id={id} className="r4-ask-command">{shown.text}</pre>
      {shown.clipped ? (
        <button type="button" className="r4-ask-more" onClick={showAll}>
          Show all {shown.total} lines
        </button>
      ) : null}
    </>
  );
}

function ApprovalTitle({ ask, id }: { ask: ApprovalAsk; id: string }) {
  return (
    <div className="r4-ask-title" id={id}>
      Approve: {toolLabel(ask.tool)}
      {hasPlainLabel(ask.tool) ? <code className="r4-ask-tool"> {ask.tool}</code> : null}
      {ask.agent ? <span className="r4-ask-agent"> · asked by {ask.agent}</span> : null}
    </div>
  );
}

/** What is being approved: the command verbatim, else the description. */
function ApprovalBody({ ask, id }: { ask: ApprovalAsk; id: string }) {
  const body = askBody(ask.description);
  if (body.command) {
    return (
      <>
        {body.lead && !hasPlainLabel(ask.tool) ? <div className="r4-ask-desc">{body.lead}</div> : null}
        <CommandBlock id={id} command={body.command} />
      </>
    );
  }
  return body.lead ? <div id={id} className="r4-ask-desc">{body.lead}</div> : null;
}

function ApprovalCard({ ask }: { ask: ApprovalAsk }) {
  const answer = (decision: ApprovalDecision) => post({ type: 'approvalDecision', id: ask.id, decision });
  const card = useChoiceCard<ApprovalDecision>(APPROVAL_KEYS, ask.options, approvalKeys(ask.options), answer);
  const titleId = useId();
  const bodyId = useId();
  return (
    <div ref={card.ref} className="r4-ask-card" tabIndex={0} onKeyDown={card.onKeyDown} role="alertdialog" aria-labelledby={titleId} aria-describedby={bodyId}>
      <ApprovalTitle ask={ask} id={titleId} />
      <ApprovalBody ask={ask} id={bodyId} />
      {ask.fenced ? <div className="r4-ask-fence">fenced: {ask.fenceReason || 'this call only'}</div> : null}
      {ask.path ? <div className="r4-ask-path">{ask.path}</div> : null}
      {ask.diff ? <DiffBlock diff={ask.diff} /> : null}
      <div className="r4-ask-actions">
        {ask.options.map((decision) => (
          <ChoiceButton key={decision} label={DECISION_LABEL[decision]} selected={card.selected === decision} primary={decision === 'once'} onClick={() => answer(decision)} />
        ))}
      </div>
      <StateLine line={card.line} />
    </div>
  );
}

/** The card's state in words, announced when it changes. A change is
 * brought into view inside the stack (in a short or narrow view the line
 * can sit below the stack's fold); the narrowest view gets fewer words. */
function StateLine({ line }: { line: CardLine }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef(line.long);
  useEffect(() => {
    if (shown.current === line.long) return;
    shown.current = line.long;
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, [line.long]);
  return (
    <div ref={ref} className="r4-ask-keys" role="status" aria-live="polite">
      <span className="r4-ask-line-long">{line.long}</span>
      <span className="r4-ask-line-short">{line.short}</span>
    </div>
  );
}

function QuestionCard({ ask }: { ask: QuestionAsk }) {
  const [text, setText] = useState('');
  const [tooSoon, setTooSoon] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const [place, setTyping] = useKeyboardPlace(ref);
  useCardFocus(ref, () => setTyping(true));
  const guarded = useGuard();
  const answer = (value: string | null) => post({ type: 'askUserAnswer', id: ask.id, answer: value });
  /** Enter and Esc (lib/ask-keys.ts `questionKey`): neither answers inside the
   * typing guard, and Esc never throws an answer away unseen. */
  const steps: Record<Exclude<QuestionKeyStep, 'pass'>, () => void> = {
    'too-soon': () => setTooSoon(true),
    clear: () => setText(''),
    decline: () => answer(null),
    send: () => answer(text.trim()),
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    const step = questionKey({ key: event.key, guarded: guarded(Date.now()), text });
    if (step === 'pass') return;
    event.preventDefault();
    steps[step]();
  };
  const titleId = useId();
  const bodyId = useId();
  return (
    <div className="r4-ask-card" role="dialog" aria-labelledby={titleId} aria-describedby={bodyId}>
      <div className="r4-ask-title" id={titleId}>The agent asks</div>
      <div className="r4-ask-desc" id={bodyId}>{ask.question}</div>
      {ask.options.length > 0 ? (
        <div className="r4-ask-actions">
          {ask.options.map((option) => (
            <button key={option} type="button" className="r4-btn" onClick={() => answer(option)}>
              {option}
            </button>
          ))}
        </div>
      ) : null}
      <form
        className="r4-ask-actions"
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) answer(text.trim());
        }}
      >
        <input
          ref={ref}
          className="r4-ask-input"
          value={text}
          placeholder="Your answer"
          aria-label="Your answer"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="submit" className="r4-btn r4-btn-primary" disabled={!text.trim()}>
          Answer (Enter)
        </button>
        <button type="button" className="r4-btn" onClick={() => answer(null)}>
          Decline (Esc)
        </button>
      </form>
      <StateLine line={cardLine(place, tooSoon, QUESTION_KEYS)} />
    </div>
  );
}

function showLastReply(): void {
  const transcript = document.querySelector('.r4-transcript');
  transcript?.scrollTo({ top: transcript.scrollHeight });
}

/** The plan the card asks about: its text, or where to read it. */
function PlanText({ plan, id }: { plan: string; id: string }): ReactNode {
  if (plan) {
    return (
      <div className="r4-ask-plan" id={id} tabIndex={0} aria-label="The plan">
        <MarkdownContent text={plan} isStreaming={false} />
      </div>
    );
  }
  return (
    <div className="r4-ask-desc" id={id}>
      The plan is the agent's last reply above.{' '}
      <button type="button" className="r4-ask-more" onClick={showLastReply}>
        Show the plan
      </button>
    </div>
  );
}

/** After a typed revision the card shows the agent's latest reply; the
 * replies before it (the earlier plan) stay one click away, and are shown
 * open when the latest reply is one short line (a notice, not a plan). */
function EarlierPlan({ earlier, open }: { earlier: string[]; open: boolean }) {
  return (
    <details className="r4-ask-earlier" open={open}>
      <summary>{earlierPlanLabel(earlier.length)}</summary>
      {earlier.map((text, i) => (
        <div key={i} className="r4-ask-plan" tabIndex={0}>
          <MarkdownContent text={text} isStreaming={false} />
        </div>
      ))}
    </details>
  );
}

function PlanCard({ ask, sessionId }: { ask: PlanAsk; sessionId: string }) {
  const earlier = ask.earlier ?? [];
  const dispatch = useAppDispatch();
  const run = (action: PlanAction) => {
    dispatch({ type: 'ui/planAnswer', sessionId });
    post({ type: 'confirmPlan', action });
  };
  const card = useChoiceCard<PlanAction>(PLAN_KEYS, PLAN_ORDER, PLAN_KEYS_BOTH, run);
  const titleId = useId();
  const bodyId = useId();
  return (
    <div ref={card.ref} className="r4-ask-card" tabIndex={0} onKeyDown={card.onKeyDown} role="alertdialog" aria-labelledby={titleId} aria-describedby={bodyId}>
      <div className="r4-ask-title" id={titleId}>Plan ready: run it?</div>
      {ask.request ? <div className="r4-ask-agent r4-ask-request" title={ask.request}>For your request: {ask.request}</div> : null}
      {earlier.length ? <div className="r4-ask-agent">{PLAN_LATEST_TEXT}</div> : null}
      <PlanText plan={ask.plan} id={bodyId} />
      {earlier.length ? <EarlierPlan earlier={earlier} open={earlierPlanOpen(ask.plan)} /> : null}
      <div className="r4-ask-actions">
        {PLAN_ORDER.map((action) => (
          <ChoiceButton key={action} label={PLAN_LABEL[action]} selected={card.selected === action} primary={action === 'execute_ask'} onClick={() => run(action)} />
        ))}
      </div>
      <StateLine line={card.line} />
    </div>
  );
}

/** Shift+Tab from anywhere outside the cards moves to the first card: the
 * way in for a card that stood back while the user was typing. */
function useShiftTabToCards(stack: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Tab' || !event.shiftKey || focusInCards()) return;
      const target = stack.current?.querySelector<HTMLElement>('.r4-ask-card[tabindex], .r4-ask-input');
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      target.focus();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

function CardStack({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useShiftTabToCards(ref);
  return (
    <section ref={ref} className="r4-ask-stack" aria-label="Waiting for you">
      {children}
    </section>
  );
}

/** The open cards of the session on screen, oldest first. */
export default function AskCards() {
  const { currentId, asks } = useApp();
  const open = openAsks(asks, currentId);
  if (!open || !currentId) return null;
  const { approvals, questions, plan } = open;
  return (
    <CardStack>
      {approvals.map((ask) => (
        <ApprovalCard key={`a-${ask.id}`} ask={ask} />
      ))}
      {questions.map((ask) => (
        <QuestionCard key={`q-${ask.id}`} ask={ask} />
      ))}
      {plan !== undefined ? <PlanCard ask={plan} sessionId={currentId} /> : null}
    </CardStack>
  );
}
