/**
 * The composer (plan section 2.2: `› ` and the input; the placeholder never
 * carries status). Controlled: the mount owns the ComposerState. Task w1-04;
 * UX review 2026-12-30: web-next-persona-16 (a visible Send), -rubric-22
 * (queued messages are labelled and can be withdrawn), -persona-09 (the
 * first Escape says that one more stops), -rubric-05 (commands).
 *
 * DOM:
 *
 *   <div class="r4-composer">
 *     <div class="r4-queued-block">                  only when state.queued is not empty
 *       <p class="r4-queued-title" id={id}>{QUEUED_TITLE}</p>
 *       <ul class="r4-queued" aria-labelledby={id}>
 *         <li>                                       one per queued message, oldest first
 *           <span class="r4-queued-text">› {first line of the message}</span>
 *           <button type="button" class="r4-queued-action r4-queued-edit"
 *                   aria-label="Edit queued message: {first line}">Edit</button>
 *           <button type="button" class="r4-queued-action r4-queued-remove"
 *                   aria-label="Remove queued message: {first line}">Remove</button>
 *         </li>
 *       </ul>
 *     </div>
 *     <div class="r4-composer-row">
 *       <textarea class="r4-composer-input" aria-label="Message"
 *                 placeholder={PLACEHOLDER} rows={1} value={state.text}
 *                 disabled={disabled} />
 *       <button type="button" class="r4-composer-send" data-intent={intent}
 *               disabled={disabled, or intent is "none" or "no-command"}>{label}</button>
 *     </div>
 *     <p class="r4-composer-hint">{hint}</p>
 *     <p class="r4-composer-status" role="status">   always rendered (a live region must
 *                                                    exist before its text)
 *       {ESC_AGAIN_HINT}                             for ESC_ESC_MS after an Escape that
 *                                                    did not stop, while a turn runs
 *       {notice}                                     otherwise, when the mount gives one
 *     </p>
 *   </div>
 *
 * `intent` is `composerIntent(state.text, { running, commands })`: what
 * Enter does now. The button's `label` and the `hint` say exactly that
 * (decision D2):
 *
 *   intent       label   hint
 *   none, send   Send    COMPOSER_HINT
 *   queue        Queue   COMPOSER_HINT_RUNNING
 *   command      Run     COMPOSER_HINT_COMMAND
 *   no-command   Send    COMPOSER_HINT_NO_COMMAND   (the button is disabled)
 *
 * While a turn runs and the input is blank the label is Queue and the
 * hint COMPOSER_HINT_RUNNING. While `disabled` the hint is empty: nothing
 * can be sent.
 *
 * `PLACEHOLDER` is the core's constant (`Message R4…`), never another text.
 *
 * - change event: `onState(composerInput(state, event.target.value))`.
 * - keydown: `composerKey(state, keyOf(event), { running, sinceEscapeMs,
 *   commands })`. `sinceEscapeMs` is `now() − (time of the previous Escape
 *   keydown)`, or undefined when there was none; every Escape keydown
 *   records `now()`. When `used`: `event.preventDefault()`; when the state
 *   object changed: `onState(newState)`; when there is an effect:
 *   `onEffect(effect)` (after `onState`). A `stop` forgets the Escape, so a
 *   third quick Escape does not stop the next turn too.
 * - The Send button does what Enter does, then gives the focus to the
 *   input (the button is disabled once the input is empty).
 * - Edit: `onState(editQueued(state, index))`; Remove:
 *   `onState(removeQueued(state, index))`. Both give the focus to the
 *   input: the button that had it is gone.
 * - `pageEscape`: while a turn runs, an Escape keydown that reaches the
 *   document unused (not `defaultPrevented`) from outside a text field, a
 *   select, an Ask card, a dialog, a listbox or a menu counts as the
 *   input's Escape: Esc Esc stops with the focus on the page or on a row.
 * - A key of an IME composition (`isComposing`) is left to the IME: its
 *   Enter commits the composition, its Escape cancels it.
 * - `now` defaults to `Date.now`.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ChangeEvent, KeyboardEvent, ReactElement, RefObject } from "react";

import { PLACEHOLDER } from "../core";
import { composerInput, composerIntent, composerKey, editQueued, removeQueued } from "../model/composer";
import {
  COMPOSER_HINT,
  COMPOSER_HINT_COMMAND,
  COMPOSER_HINT_NO_COMMAND,
  COMPOSER_HINT_RUNNING,
  ESC_AGAIN_HINT,
  ESC_ESC_MS,
  QUEUED_TITLE,
  isComposing,
  keyOf,
} from "../types";
import type { ComposerEffect, ComposerIntent, ComposerKeyResult, ComposerState, KeyPress } from "../types";

export interface ComposerProps {
  state: ComposerState;
  onState: (state: ComposerState) => void;
  onEffect: (effect: ComposerEffect) => void;
  /** A turn of the session on screen runs. */
  running: boolean;
  /** A read-only child Thread: the input is disabled. */
  disabled?: boolean;
  now?: () => number;
  /** The mount's command names (ComposerEnv `commands`). */
  commands?: readonly string[];
  /** One line the mount says under the input (a command's answer). */
  notice?: string;
  /** Escape on the page counts too (see above). */
  pageEscape?: boolean;
}

/** Where an Escape is somebody else's key, or text being typed. */
const NOT_THE_PAGE =
  "input, textarea, select, [contenteditable]:not([contenteditable='false']), .r4-ask, dialog, [role='dialog'], [role='listbox'], [role='menu']";

function isPageEscape(event: globalThis.KeyboardEvent): boolean {
  if (event.key !== "Escape" || event.defaultPrevented || isComposing(event)) return false;
  const target = event.target;
  return !(target instanceof Element) || target.closest(NOT_THE_PAGE) === null;
}

function firstLine(message: string): string {
  return message.split("\n", 1)[0] ?? "";
}

interface EscapeStop {
  /** The first Escape was pressed: one more stops. */
  armed: boolean;
  /** Milliseconds since the previous Escape; records this one. */
  gap: () => number | undefined;
  /** What an Escape did: a stop forgets it, any other arms the hint. */
  after: (result: ComposerKeyResult) => void;
}

function useEscapeStop(running: boolean, now: (() => number) | undefined): EscapeStop {
  const previous = useRef<number | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [armed, setArmed] = useState(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  const gap = (): number | undefined => {
    const time = (now ?? Date.now)();
    const since = previous.current === undefined ? undefined : time - previous.current;
    previous.current = time;
    return since;
  };
  const after = (result: ComposerKeyResult): void => {
    clearTimeout(timer.current);
    const stopped = result.effect?.kind === "stop";
    if (stopped) previous.current = undefined;
    setArmed(running && !stopped);
    if (running && !stopped) timer.current = setTimeout(() => setArmed(false), ESC_ESC_MS);
  };
  return { armed: armed && running, gap, after };
}

/** Escape on the page: `onEscape` is called for each one while `active`. */
function usePageEscape(active: boolean, onEscape: (event: globalThis.KeyboardEvent) => void): void {
  const handler = useRef(onEscape);
  handler.current = onEscape;
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (isPageEscape(event)) handler.current(event);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active]);
}

function Queued(props: { queued: readonly string[]; onEdit: (index: number) => void; onRemove: (index: number) => void }): ReactElement | null {
  const id = useId();
  if (props.queued.length === 0) return null;
  return (
    <div className="r4-queued-block">
      <p className="r4-queued-title" id={id}>
        {QUEUED_TITLE}
      </p>
      <ul className="r4-queued" aria-labelledby={id}>
        {props.queued.map((message, index) => (
          <li key={`${index}:${message}`}>
            <span className="r4-queued-text">› {firstLine(message)}</span>
            <button
              type="button"
              className="r4-queued-action r4-queued-edit"
              aria-label={`Edit queued message: ${firstLine(message)}`}
              onClick={() => props.onEdit(index)}
            >
              Edit
            </button>
            <button
              type="button"
              className="r4-queued-action r4-queued-remove"
              aria-label={`Remove queued message: ${firstLine(message)}`}
              onClick={() => props.onRemove(index)}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The button's label and the line under the input, by what Enter does. */
const SAYS: Readonly<Record<Exclude<ComposerIntent, "none">, { label: string; hint: string }>> = {
  send: { label: "Send", hint: COMPOSER_HINT },
  queue: { label: "Queue", hint: COMPOSER_HINT_RUNNING },
  command: { label: "Run", hint: COMPOSER_HINT_COMMAND },
  "no-command": { label: "Send", hint: COMPOSER_HINT_NO_COMMAND },
};

function saysFor(intent: ComposerIntent, running: boolean): { label: string; hint: string } {
  if (intent !== "none") return SAYS[intent];
  return running ? SAYS.queue : SAYS.send;
}

function statusText(armed: boolean, notice: string | undefined): string {
  return armed ? ESC_AGAIN_HINT : (notice ?? "");
}

/** Runs one key through the model and tells the mount what changed. */
function useKeys(props: ComposerProps, escape: EscapeStop): (press: KeyPress) => ComposerKeyResult {
  return (press) => {
    const isEscape = press.key === "Escape";
    const env = { running: props.running, sinceEscapeMs: isEscape ? escape.gap() : undefined, commands: props.commands };
    const result = composerKey(props.state, press, env);
    if (isEscape) escape.after(result);
    if (!result.used) return result;
    if (result.state !== props.state) props.onState(result.state);
    if (result.effect !== undefined) props.onEffect(result.effect);
    return result;
  };
}

function InputRow(props: {
  composer: ComposerProps;
  intent: ComposerIntent;
  label: string;
  input: RefObject<HTMLTextAreaElement | null>;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onSend: () => void;
}): ReactElement {
  const { state, disabled } = props.composer;
  const onChange = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    props.composer.onState(composerInput(state, event.target.value));
  };
  return (
    <div className="r4-composer-row">
      <textarea
        className="r4-composer-input"
        aria-label="Message"
        placeholder={PLACEHOLDER}
        rows={1}
        value={state.text}
        disabled={disabled}
        ref={props.input}
        onChange={onChange}
        onKeyDown={props.onKeyDown}
      />
      <button
        type="button"
        className="r4-composer-send"
        data-intent={props.intent}
        disabled={disabled === true || props.intent === "none" || props.intent === "no-command"}
        onClick={props.onSend}
      >
        {props.label}
      </button>
    </div>
  );
}

export function Composer(props: ComposerProps): ReactElement {
  const input = useRef<HTMLTextAreaElement>(null);
  const escape = useEscapeStop(props.running, props.now);
  const key = useKeys(props, escape);
  const focusInput = useCallback(() => input.current?.focus(), []);

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (isComposing(event.nativeEvent)) return;
    if (key(keyOf(event)).used) event.preventDefault();
  }

  usePageEscape(props.pageEscape === true && props.running && props.disabled !== true, (event) => {
    if (key({ key: "Escape" }).used) event.preventDefault();
  });

  const onSend = (): void => {
    key({ key: "Enter" });
    focusInput();
  };
  const onEdit = (index: number): void => {
    props.onState(editQueued(props.state, index));
    focusInput();
  };
  const onRemove = (index: number): void => {
    props.onState(removeQueued(props.state, index));
    focusInput();
  };

  const intent = composerIntent(props.state.text, { running: props.running, commands: props.commands });
  const says = saysFor(intent, props.running);

  return (
    <div className="r4-composer">
      <Queued queued={props.state.queued} onEdit={onEdit} onRemove={onRemove} />
      <InputRow composer={props} intent={intent} label={says.label} input={input} onKeyDown={onKeyDown} onSend={onSend} />
      <p className="r4-composer-hint">{props.disabled === true ? "" : says.hint}</p>
      <p className="r4-composer-status" role="status">
        {statusText(escape.armed, props.notice)}
      </p>
    </div>
  );
}
