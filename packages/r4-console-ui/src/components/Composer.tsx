/**
 * The composer (plan section 2.2: `› ` and the input; the placeholder never
 * carries status). Controlled: the mount owns the ComposerState. Task w1-04.
 *
 * DOM:
 *
 *   <div class="r4-composer">
 *     <ul class="r4-queued">                         only when state.queued is not empty
 *       <li>› {first line of the message}</li>       one per queued message, oldest first
 *     </ul>
 *     <textarea class="r4-composer-input" aria-label="Message"
 *               placeholder={PLACEHOLDER} rows={1} value={state.text}
 *               disabled={disabled} />
 *   </div>
 *
 * `PLACEHOLDER` is the core's constant (`Message R4…`), never another text.
 *
 * - change event: `onState(composerInput(state, event.target.value))`.
 * - keydown: `composerKey(state, keyOf(event), { running, sinceEscapeMs })`.
 *   `sinceEscapeMs` is `now() − (time of the previous Escape keydown)`, or
 *   undefined when there was none; every Escape keydown records `now()`.
 *   When `used`: `event.preventDefault()`; when the state object changed:
 *   `onState(newState)`; when there is an effect: `onEffect(effect)`
 *   (after `onState`). A `stop` forgets the Escape, so a third quick
 *   Escape does not stop the next turn too.
 * - A key of an IME composition (`isComposing`) is left to the IME: its
 *   Enter commits the composition, its Escape cancels it.
 * - `now` defaults to `Date.now`.
 */

import { useRef } from "react";
import type { ChangeEvent, KeyboardEvent, ReactElement } from "react";

import { PLACEHOLDER } from "../core";
import { composerInput, composerKey } from "../model/composer";
import { isComposing, keyOf } from "../types";
import type { ComposerEffect, ComposerState } from "../types";

export interface ComposerProps {
  state: ComposerState;
  onState: (state: ComposerState) => void;
  onEffect: (effect: ComposerEffect) => void;
  /** A turn of the session on screen runs. */
  running: boolean;
  /** A read-only child Thread: the input is disabled. */
  disabled?: boolean;
  now?: () => number;
}

export function Composer(props: ComposerProps): ReactElement {
  const previousEscape = useRef<number | undefined>(undefined);

  function onChange(event: ChangeEvent<HTMLTextAreaElement>): void {
    props.onState(composerInput(props.state, event.target.value));
  }

  /** Milliseconds since the previous Escape; records this one. */
  function escapeGap(): number | undefined {
    const time = (props.now ?? Date.now)();
    const gap = previousEscape.current === undefined ? undefined : time - previousEscape.current;
    previousEscape.current = time;
    return gap;
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (isComposing(event.nativeEvent)) return;
    const sinceEscapeMs = event.key === "Escape" ? escapeGap() : undefined;
    const result = composerKey(props.state, keyOf(event), { running: props.running, sinceEscapeMs });
    if (!result.used) return;
    event.preventDefault();
    if (result.effect?.kind === "stop") previousEscape.current = undefined;
    if (result.state !== props.state) props.onState(result.state);
    if (result.effect !== undefined) props.onEffect(result.effect);
  }

  return (
    <div className="r4-composer">
      {props.state.queued.length > 0 && (
        <ul className="r4-queued">
          {props.state.queued.map((message, index) => (
            <li key={`${index}:${message}`}>› {message.split("\n", 1)[0]}</li>
          ))}
        </ul>
      )}
      <textarea
        className="r4-composer-input"
        aria-label="Message"
        placeholder={PLACEHOLDER}
        rows={1}
        value={props.state.text}
        disabled={props.disabled}
        onChange={onChange}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}
