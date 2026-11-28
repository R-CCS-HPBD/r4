/**
 * The Ask card in the dock (plan sections 2.2, 2.3 [80-C]). Task w1-03.
 *
 * The component keeps an AskCardState (`askCardFor(undefined, ask)` at
 * first, and again whenever `ask.id` or `sid` changes: Ask ids are unique
 * only within a session). Keys go through
 * `askCardKey`; an effect goes out as `send(askCommand(sid, ask, effect))`.
 *
 * DOM:
 *
 *   <section class="r4-ask r4-ask-<kind>" role="group" aria-label={ask.prompt}
 *            tabIndex={0} onKeyDown>
 *     <div class="r4-ask-title">{origin ? `from ${origin} › ` : ""}{ask.prompt}</div>
 *     <pre class="r4-ask-preview">{ask.preview}</pre>        only with a preview
 *     <p class="r4-ask-reason">{ask.reason}</p>              only with a reason
 *     stage choose:
 *       <ol class="r4-ask-options">
 *         <li><button type="button" class="r4-ask-option[ r4-selected]"
 *              data-option={id} aria-pressed={selected}>{key} {label}</button></li>
 *       </ol>
 *       (rows from the core's `askOptions(ask, state.selected)`: the button
 *        text is `${key} ${label}`, e.g. `1 Yes, once`)
 *     stage note:
 *       <div class="r4-ask-note">{pending ? "note › " : "answer › "}{state.note}</div>
 *     stage confirm:
 *       <p class="r4-ask-confirm">{CONFIRM_REJECT for an approval, else CONFIRM_DISMISS}</p>
 *   </section>
 *
 * - keydown on the section: `askCardKey(state, ask, keyOf(event))`; when
 *   `used`, `event.preventDefault()`; the new state is kept; an effect is
 *   sent. Not passed to `askCardKey` (and not prevented): a key of an IME
 *   composition, and Enter or Space on an option button (its click
 *   answers with THAT option, not the selected one).
 * - A click on an option button answers with that option at once:
 *   `send(askCommand(sid, ask, { kind: "answer", askId: ask.id, optionId }))`
 *   and the state becomes a fresh card.
 * - `autoFocus`: the section takes the focus when it mounts (default false:
 *   no focus steal, plan section 2.2).
 */

import { type KeyboardEvent, type ReactElement, useEffect, useRef, useState } from "react";

import { type Ask, askOptions } from "../core";
import { askCardFor, askCardKey, askCommand } from "../model/ask-card";
import {
  type AskCardState,
  type Command,
  CONFIRM_DISMISS,
  CONFIRM_REJECT,
  isButtonActivation,
  isComposing,
  keyOf,
} from "../types";

export interface AskCardProps {
  sid: string;
  ask: Ask;
  /** The title of the Task the Ask comes from, when it is not the Thread
   * on screen. */
  origin?: string;
  send: (command: Command) => void;
  autoFocus?: boolean;
}

/** The card's state with the session it belongs to: Ask ids are unique
 * only within a session, so a state of another session is never reused. */
interface OwnedState {
  sid: string;
  card: AskCardState;
}

interface StageViewProps {
  ask: Ask;
  state: AskCardState;
  onOption: (optionId: string) => void;
}

function OptionList(props: StageViewProps): ReactElement {
  return (
    <ol className="r4-ask-options">
      {askOptions(props.ask, props.state.selected).map((option) => (
        <li key={option.id}>
          <button
            type="button"
            className={option.selected ? "r4-ask-option r4-selected" : "r4-ask-option"}
            data-option={option.id}
            aria-pressed={option.selected}
            onClick={() => props.onOption(option.id)}
          >
            {`${option.key} ${option.label}`}
          </button>
        </li>
      ))}
    </ol>
  );
}

function StageView(props: StageViewProps): ReactElement {
  if (props.state.stage === "choose") return <OptionList {...props} />;
  if (props.state.stage === "note") {
    return (
      <div className="r4-ask-note">
        {props.state.pending === undefined ? "answer › " : "note › "}
        {props.state.note}
      </div>
    );
  }
  return (
    <p className="r4-ask-confirm">{props.ask.kind === "approval" ? CONFIRM_REJECT : CONFIRM_DISMISS}</p>
  );
}

function cardOf(owned: OwnedState | undefined, sid: string, ask: Ask): AskCardState {
  return askCardFor(owned?.sid === sid ? owned.card : undefined, ask);
}

export function AskCard(props: AskCardProps): ReactElement {
  const sectionRef = useRef<HTMLElement>(null);
  const [owned, setOwned] = useState<OwnedState | undefined>(undefined);
  const cardState = cardOf(owned, props.sid, props.ask);
  const setState = (card: AskCardState): void => setOwned({ sid: props.sid, card });

  useEffect(() => {
    if (props.autoFocus === true) sectionRef.current?.focus();
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (isComposing(event.nativeEvent) || isButtonActivation(event)) return;
    const result = askCardKey(cardState, props.ask, keyOf(event));
    if (result.used) event.preventDefault();
    setState(result.state);
    if (result.effect) props.send(askCommand(props.sid, props.ask, result.effect));
  }

  function onOption(optionId: string): void {
    setState(askCardFor(undefined, props.ask));
    props.send(askCommand(props.sid, props.ask, { kind: "answer", askId: props.ask.id, optionId }));
  }

  return (
    <section
      ref={sectionRef}
      className={`r4-ask r4-ask-${props.ask.kind}`}
      role="group"
      aria-label={props.ask.prompt}
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      <div className="r4-ask-title">
        {props.origin ? `from ${props.origin} › ` : ""}
        {props.ask.prompt}
      </div>
      {props.ask.preview ? <pre className="r4-ask-preview">{props.ask.preview}</pre> : null}
      {props.ask.reason ? <p className="r4-ask-reason">{props.ask.reason}</p> : null}
      <StageView ask={props.ask} state={cardState} onOption={onOption} />
    </section>
  );
}
