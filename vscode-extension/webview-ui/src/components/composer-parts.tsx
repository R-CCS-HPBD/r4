/**
 * The composer's presentational pieces: the two popups, the editor chip, the
 * notice row, the quick chips and the usage chip. No state of their own
 * beyond what a row needs to show itself; the composer owns the draft.
 */
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { formatCostChip, formatCostTooltip } from '@/lib/cost-chip';
import type { SlashSuggestion } from '@/lib/mgmt-slash';
import type { CostStatePayload, MgmtCardKind } from '@/types/protocol';
import type { ChatModel } from './composer-hooks';

/** Compact formatter: 123456 → '123.5k'. */
function formatTokens(count: number): string {
  return count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count);
}

/** Keep the highlighted option on screen in a bounded, scrolling list. */
function useSelectedInView(index: number): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [index]);
  return ref;
}

interface PopupProps<T> {
  label: string;
  items: readonly T[];
  index: number;
  keyOf: (item: T) => string;
  onPick: (index: number) => void;
  children: (item: T) => ReactNode;
}

/** A bounded listbox above the textarea (slash commands, `@` files). */
function ComposerPopup<T>(props: PopupProps<T>): ReactElement {
  const selectedRef = useSelectedInView(props.index);
  return (
    <div className="r4-slash-popup" role="listbox" aria-label={props.label}>
      {props.items.map((item, idx) => (
        <div
          key={props.keyOf(item)}
          ref={idx === props.index ? selectedRef : undefined}
          role="option"
          aria-selected={idx === props.index}
          className={`r4-slash-option${idx === props.index ? ' selected' : ''}`}
          onMouseDown={(e) => {
            e.preventDefault();
            props.onPick(idx);
          }}
        >
          {props.children(item)}
        </div>
      ))}
    </div>
  );
}

export function MentionPopup(props: { items: readonly string[]; index: number; onPick: (index: number) => void }): ReactElement {
  return (
    <ComposerPopup label="Workspace files" items={props.items} index={props.index} keyOf={(path) => path} onPick={props.onPick}>
      {(path) => <span className="r4-slash-name">@{path}</span>}
    </ComposerPopup>
  );
}

export function SlashPopup(props: { items: readonly SlashSuggestion[]; index: number; onPick: (index: number) => void }): ReactElement {
  return (
    <ComposerPopup label="Slash commands" items={props.items} index={props.index} keyOf={(s) => s.name} onPick={props.onPick}>
      {(s) => (
        <>
          <span className="r4-slash-name">/{s.name}</span>
          <span className="r4-slash-hint" title={s.hint}>{s.hint}</span>
        </>
      )}
    </ComposerPopup>
  );
}

/** The file open in the editor. It is shown, not attached: the label says so,
 * and × hides it until the editor moves to another place. */
export function EditorChip({ chip }: { chip: string | null }): ReactElement | null {
  const [hidden, setHidden] = useState<string | null>(null);
  if (!chip || hidden === chip) return null;
  return (
    <div className="r4-editor-context-chip" title="The file open in the editor. It is not sent with your message; use @ to mention a file.">
      <span className="r4-editor-context-text">Open in editor: {chip}</span>
      <button type="button" className="r4-editor-context-hide" aria-label="Hide the open-file chip" title="Hide until the editor changes" onClick={() => setHidden(chip)}>
        ×
      </button>
    </div>
  );
}

export interface NoticeAction {
  label: string;
  title?: string;
  run: () => void;
}

/** One line under the textarea: why nothing was sent, or a question that only
 * Enter answers. Announced to assistive technology. `inFooter`: its action is
 * also a button of the status line (Restart agent), so a short pane, where
 * this is one clipped line (its title has all of it), leaves the copy out. */
export function ComposerNotice({ text, actions, inFooter }: { text: string; actions: NoticeAction[]; inFooter?: boolean }): ReactElement {
  return (
    <div className="r4-composer-notice" role="status" aria-live="polite" data-footer-action={inFooter ? '' : undefined}>
      <span className="r4-composer-notice-text" title={text}>{text}</span>
      {actions.map((action) => (
        <button key={action.label} type="button" className="r4-btn" title={action.title ?? action.label} onClick={action.run}>
          {action.label}
        </button>
      ))}
    </div>
  );
}

const QUICK_CARDS: Array<{ kind: MgmtCardKind; label: string; title: string }> = [
  { kind: 'wf-list', label: '/workflow list', title: 'List UMRS workflows' },
  { kind: 'loop-list', label: '/loop list', title: 'List research loops' },
  { kind: 'session-view', label: '/session view', title: 'View the research session' },
  { kind: 'knowledge-status', label: '/knowledge', title: 'Knowledge graph status' },
];

/** M5: management verb quick row — one click summons the card inline. Off,
 * with the reason, while the agent is not there to answer. */
export function QuickCards({ blocked, onSummon }: { blocked: string | null; onSummon: (kind: MgmtCardKind) => void }): ReactElement {
  return (
    <div className="r4-composer-row r4-mgmt-chips">
      {QUICK_CARDS.map((card) => (
        <button key={card.kind} type="button" className="r4-chip" disabled={Boolean(blocked)} onClick={() => onSummon(card.kind)} title={blocked ?? card.title}>
          {card.label}
        </button>
      ))}
    </div>
  );
}

interface Usage {
  prompt: number;
  completion: number;
  total: number;
}

function costWarn(cost: CostStatePayload): string {
  return cost.context_used_tokens / Math.max(1, cost.context_limit_tokens) > 0.8 ? ' r4-usage-chip-warn' : '';
}

export function UsageChip({ cost, usage }: { cost?: CostStatePayload; usage?: Usage }): ReactElement | null {
  if (cost) {
    return (
      <span className={`r4-usage-chip${costWarn(cost)}`} title={formatCostTooltip(cost)}>
        {formatCostChip(cost)}
      </span>
    );
  }
  if (!usage) return null;
  return (
    <span
      className={`r4-usage-chip${usage.total > 100_000 ? ' r4-usage-chip-warn' : ''}`}
      title={`${usage.prompt.toLocaleString()} in · ${usage.completion.toLocaleString()} out`}
    >
      ⚡ {formatTokens(usage.total)}
    </span>
  );
}

/** A `/name` that matches no command: said where the list would be. */
export function SlashNoMatch({ text }: { text: string }): ReactElement | null {
  if (!text) return null;
  return (
    <div className="r4-slash-none" role="status">
      {text}
    </div>
  );
}

/** The chat's model. Off, with the reason, while the agent is not there.
 * One list everywhere (review 2026-12-30): the models that are ready now.
 * With none, the one row says why (loading, signed out, or none started). */
export function ModelSelect({ model, blocked }: { model: ChatModel; blocked: string | null }): ReactElement {
  const empty = model.emptyReason;
  return (
    <div className="r4-composer-row r4-model-row">
      <select
        className="r4-select"
        value={model.selected}
        onChange={(e) => model.change(e.target.value)}
        disabled={Boolean(blocked)}
        title={blocked ?? (empty || 'Model used for this chat')}
        aria-label="Chat model"
      >
        {empty ? <option value="">{empty}</option> : null}
        {model.options.map((endpoint) => (
          <option key={endpoint.id} value={endpoint.id}>
            {endpoint.label}
          </option>
        ))}
      </select>
    </div>
  );
}

interface SendOrStopProps {
  running: boolean;
  canSend: boolean;
  blocked: string | null;
  onSend: () => void;
  onStop: () => void;
}

export function SendOrStop(props: SendOrStopProps): ReactElement {
  if (props.running) {
    return (
      <button type="button" className="r4-btn r4-btn-stop" onClick={props.onStop} title="Stop the current reply">
        ■ Stop
      </button>
    );
  }
  return (
    <button
      type="button"
      className="r4-btn r4-btn-primary r4-btn-send"
      onClick={props.onSend}
      disabled={!props.canSend}
      title={props.blocked ?? 'Send message'}
    >
      Send <span className="r4-send-arrow" aria-hidden="true">➤</span>
    </button>
  );
}
