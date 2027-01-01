/**
 * The Ask card in the dock (plan sections 2.2, 2.3 [80-C]). Task w1-03;
 * reworked after the UX review of 2026-12-30 (web-next-rubric-08, -09,
 * -10, -11, web-next-persona-05).
 *
 * The component keeps an AskCardState (`askCardFor(undefined, ask, t)`
 * where t is when this Ask's card first drew; again whenever `ask.id` or
 * `sid` changes: Ask ids are unique only within a session). Keys go
 * through `askCardKey(state, ask, press, now())`; an effect goes out as
 * `send(askCommand(sid, ask, effect))`.
 *
 * DOM:
 *
 *   <section class="r4-ask r4-ask-<kind>" role="group"
 *            aria-label={askCardLabel(ask)} tabIndex={0} onKeyDown>
 *     <div class="r4-ask-kind">{askKindLabel(ask)}</div>
 *     <div class="r4-ask-title">{origin ? `from ${origin} › ` : ""}{ask.prompt}</div>
 *     <pre class="r4-ask-preview">{ask.preview}</pre>        only with a preview
 *     <p class="r4-ask-reason">{ask.reason}</p>              only with a reason
 *     stage choose, and stage note of an Ask with options:
 *       <ol class="r4-ask-options">
 *         <li><button type="button" class="r4-ask-option[ r4-selected]"
 *              data-option={id} aria-pressed={selected}
 *              tabIndex={Tab stop ? 0 : -1}>{key} {label}</button></li>
 *       </ol>
 *       (rows from the core's `askOptions(ask, state.selected)`: the button
 *        text is `${key} ${label}`, e.g. `1 Yes, once`; the stylesheet
 *        draws the mark of the selected one. A fresh card marks none
 *        (`NO_SELECTION`, task D-25): no button is pressed until the user
 *        marks one. The Tab stop is the marked option, or, while none is
 *        marked, the option at `startSelected(ask)`.)
 *     stage choose:
 *       <div class="r4-ask-actions">
 *         <button class="r4-ask-action r4-ask-send" data-action="confirm">Confirm: {label}</button>
 *                                   only while the marked option is a standing grant
 *         <button class="r4-ask-action" data-action="note">Add a note</button>
 *                                   only when noteAllowed(ask)
 *         <button class="r4-ask-action" data-action="refuse">Dismiss…</button>
 *                                   only when no option has the id `reject` ("Refuse…" for an approval)
 *       </div>                      (no div without a button)
 *     stage note:
 *       <div class="r4-ask-note">
 *         <label for={id}>Note sent with: {key} {label}</label>   a free answer: "Your answer";
 *                                   no option marked yet: NOTE_UNMARKED_LABEL
 *         <input id={id} class="r4-ask-note-input" type="text" maxLength={NOTE_MAX} value={state.note}>
 *         <div class="r4-ask-actions">
 *           <button class="r4-ask-action r4-ask-send" data-action="send">Send “{label}” with this note</button>
 *                                   a free answer: "Send answer"; no option marked yet:
 *                                   NOTE_UNMARKED_SEND, with aria-disabled="true" (the button
 *                                   keeps its place in the Tab order and the focus; pressed, it
 *                                   sends nothing and the hint says why). 2027-01-01, UX review
 *                                   2026-12-30: it looked ready and only answered with a hint.
 *           <button class="r4-ask-action" data-action="back">Back to the choices</button>
 *                                   a free answer: "Dismiss…"
 *         </div>
 *       </div>
 *     stage confirm:
 *       <p class="r4-ask-confirm">{CONFIRM_REJECT for an approval, else CONFIRM_DISMISS}</p>
 *       <div class="r4-ask-actions">
 *         <button class="r4-ask-action r4-ask-send" data-action="reject">Refuse</button>   else "Dismiss"
 *         <button class="r4-ask-action" data-action="back">Go back</button>
 *       </div>
 *     <p class="r4-ask-keys">{askCardKeys(state, ask)}</p>
 *     <p class="r4-ask-hint" role="status">{state.hint}</p>     always there, empty without a hint
 *   </section>
 *
 * - keydown on the section: `askCardKey`; when `used`,
 *   `event.preventDefault()`; the new state is kept; an effect is sent.
 *   Not passed to `askCardKey` (and not prevented): a key of an IME
 *   composition, Enter or Space on a button (its click acts), and every
 *   key but Enter and Escape typed in the note field. In the note stage
 *   Enter or Space on an option button is the card's key like anywhere
 *   else on the card (Enter sends the note with that option, as the keys
 *   line says; the button's click would do nothing there).
 * - A click on an option button: `askCardPick` (it answers at once, but a
 *   standing grant is only marked and the focus goes to Confirm; in the
 *   note stage it changes the answer the note goes with).
 * - The options are one Tab stop (a roving tabindex): Tab enters at the
 *   marked option (while none is marked: at `startSelected(ask)`, which
 *   is thereby marked and is never a standing grant when another option
 *   exists) and goes on to the actions or the note field, so Tab never
 *   moves the mark from one option to another and never changes the
 *   answer a note goes with.
 *   The arrows move the mark, in the note stage too (from outside the
 *   field), and while an option button has the focus the focus goes with
 *   it. An option button that takes the focus some other way (a pointer,
 *   assistive technology) is marked (`askCardMark`): the focused option
 *   is always the marked one.
 * - The buttons of the actions rows are `askCardPress` with Enter
 *   (confirm, send, reject) or Escape (refuse, back), and `askCardOpenNote`.
 * - Focus: with `autoFocus` (a boolean, or a function asked at that
 *   moment; default false) the card takes the focus when it mounts and
 *   when its Ask changes: the note field of a free answer, else the
 *   section. When the stage changes, the focus goes to the note field
 *   (stage note) or to the section, so it never falls to the page when
 *   the focused button goes away. The same holds within a stage: when a
 *   render takes away the button that had the focus (Confirm, when the
 *   arrows move the mark off a standing grant), the section takes it.
 * - `now` (default `Date.now`) is the clock of the guard.
 */

import { type KeyboardEvent, type ReactElement, type RefObject, useEffect, useId, useRef, useState } from "react";

import { type Ask, askOptions } from "../core";
import {
  askCardFor,
  askCardKey,
  askCardKeys,
  askCardLabel,
  askCardMark,
  askCardNoteText,
  askCardOpenNote,
  askCardPick,
  askCardPress,
  askCommand,
  askKindLabel,
  isStandingGrant,
  noteAllowed,
  nothingMarked,
  startSelected,
} from "../model/ask-card";
import {
  type AskCardState,
  type AskKeyResult,
  type Command,
  CONFIRM_DISMISS,
  CONFIRM_REJECT,
  isButtonActivation,
  isComposing,
  keyOf,
  NOTE_MAX,
} from "../types";

export interface AskCardProps {
  sid: string;
  ask: Ask;
  /** The title of the Task the Ask comes from, when it is not the Thread
   * on screen. */
  origin?: string;
  send: (command: Command) => void;
  /** Take the focus when the card appears. A function is asked at that
   * moment (the mount says there whether the user is typing). */
  autoFocus?: boolean | (() => boolean);
  /** The guard's clock, epoch milliseconds. */
  now?: () => number;
}

/** The card's state with the session it belongs to: Ask ids are unique
 * only within a session, so a state of another session is never reused. */
interface OwnedState {
  sid: string;
  card: AskCardState;
}

/** What the card's buttons do. */
interface CardActions {
  pick: (optionId: string) => void;
  mark: (optionId: string) => void;
  press: (key: "Enter" | "Escape") => void;
  openNote: () => void;
  noteText: (text: string) => void;
}

interface StageViewProps {
  ask: Ask;
  state: AskCardState;
  actions: CardActions;
  noteId: string;
  noteRef: RefObject<HTMLInputElement | null>;
}

interface ActionSpec {
  action: string;
  label: string;
  primary?: boolean;
  /** Not available yet (the label says why): drawn so, and announced so,
   * without leaving the Tab order as a `disabled` button would. */
  unavailable?: boolean;
  run: () => void;
}

function Actions(props: { specs: readonly ActionSpec[] }): ReactElement | null {
  if (props.specs.length === 0) return null;
  return (
    <div className="r4-ask-actions">
      {props.specs.map((spec) => (
        <button
          key={spec.action}
          type="button"
          className={spec.primary === true ? "r4-ask-action r4-ask-send" : "r4-ask-action"}
          data-action={spec.action}
          aria-disabled={spec.unavailable === true ? true : undefined}
          onClick={spec.run}
        >
          {spec.label}
        </button>
      ))}
    </div>
  );
}

function OptionList(props: StageViewProps): ReactElement | null {
  if (props.ask.options.length === 0) return null;
  const tabStop = nothingMarked(props.state, props.ask) ? startSelected(props.ask) : props.state.selected;
  return (
    <ol className="r4-ask-options">
      {askOptions(props.ask, props.state.selected).map((option, index) => (
        <li key={option.id}>
          <button
            type="button"
            className={option.selected ? "r4-ask-option r4-selected" : "r4-ask-option"}
            data-option={option.id}
            aria-pressed={option.selected}
            tabIndex={index === tabStop ? 0 : -1}
            onFocus={() => props.actions.mark(option.id)}
            onClick={() => props.actions.pick(option.id)}
          >
            {`${option.key} ${option.label}`}
          </button>
        </li>
      ))}
    </ol>
  );
}

function refuseWord(ask: Ask): string {
  return ask.kind === "approval" ? "Refuse" : "Dismiss";
}

function chooseSpecs(props: StageViewProps): ActionSpec[] {
  const { ask, state, actions } = props;
  const marked = ask.options[state.selected];
  const specs: ActionSpec[] = [];
  if (marked && isStandingGrant(marked)) {
    specs.push({ action: "confirm", label: `Confirm: ${marked.label}`, primary: true, run: () => actions.press("Enter") });
  }
  if (noteAllowed(ask) && ask.options.length > 0) specs.push({ action: "note", label: "Add a note", run: actions.openNote });
  if (!ask.options.some((option) => option.id === "reject")) {
    specs.push({ action: "refuse", label: `${refuseWord(ask)}…`, run: () => actions.press("Escape") });
  }
  return specs;
}

/** The pending option as its button names it: `2 3-D local`. */
function pendingName(ask: Ask, pending: string | undefined): string | undefined {
  const index = ask.options.findIndex((option) => option.id === pending);
  const option = ask.options[index];
  return option ? `${index + 1} ${option.label}` : undefined;
}

/** The note field's label while the note has no answer to go with. */
export const NOTE_UNMARKED_LABEL = "Note (mark the answer it goes with: ↑ ↓ on a choice, or click one)";

/** The send button while the note has no answer to go with: it says what
 * is missing, and it is not available (aria-disabled). */
export const NOTE_UNMARKED_SEND = "Send with this note (mark an answer first)";

/** The texts of the note field: a free answer (an Ask without options),
 * a note for the pending option, or a note that has no option yet. */
function noteTexts(ask: Ask, pending: string | undefined): { label: string; send: string; unavailable?: boolean } {
  if (ask.options.length === 0) return { label: "Your answer", send: "Send answer" };
  const name = pendingName(ask, pending);
  if (name === undefined) return { label: NOTE_UNMARKED_LABEL, send: NOTE_UNMARKED_SEND, unavailable: true };
  const pendingLabel = ask.options.find((option) => option.id === pending)?.label ?? "";
  return { label: `Note sent with: ${name}`, send: `Send “${pendingLabel}” with this note` };
}

function NoteField(props: StageViewProps): ReactElement {
  const { ask, state, actions } = props;
  const free = ask.options.length === 0;
  const texts = noteTexts(ask, state.pending);
  return (
    <div className="r4-ask-note">
      <label htmlFor={props.noteId}>{texts.label}</label>
      <input
        id={props.noteId}
        ref={props.noteRef}
        className="r4-ask-note-input"
        type="text"
        maxLength={NOTE_MAX}
        value={state.note}
        onChange={(event) => actions.noteText(event.target.value)}
      />
      <Actions
        specs={[
          {
            action: "send",
            label: texts.send,
            primary: true,
            unavailable: texts.unavailable,
            run: () => actions.press("Enter"),
          },
          {
            action: "back",
            label: free ? `${refuseWord(ask)}…` : "Back to the choices",
            run: () => actions.press("Escape"),
          },
        ]}
      />
    </div>
  );
}

function ConfirmView(props: StageViewProps): ReactElement {
  const { ask, actions } = props;
  return (
    <>
      <p className="r4-ask-confirm">{ask.kind === "approval" ? CONFIRM_REJECT : CONFIRM_DISMISS}</p>
      <Actions
        specs={[
          { action: "reject", label: refuseWord(ask), primary: true, run: () => actions.press("Enter") },
          { action: "back", label: "Go back", run: () => actions.press("Escape") },
        ]}
      />
    </>
  );
}

function StageView(props: StageViewProps): ReactElement {
  if (props.state.stage === "confirm") return <ConfirmView {...props} />;
  return (
    <>
      <OptionList {...props} />
      {props.state.stage === "note" ? <NoteField {...props} /> : <Actions specs={chooseSpecs(props)} />}
    </>
  );
}

function cardOf(owned: OwnedState | undefined, sid: string, ask: Ask, shownAt: number): AskCardState {
  return askCardFor(owned?.sid === sid ? owned.card : undefined, ask, shownAt);
}

/** When the card of this Ask (of this session) first drew. */
function useShownAt(key: string, now: () => number): number {
  const shown = useRef<{ key: string; at: number } | undefined>(undefined);
  if (shown.current?.key !== key) shown.current = { key, at: now() };
  return shown.current.at;
}

function wantsFocus(autoFocus: AskCardProps["autoFocus"]): boolean {
  return typeof autoFocus === "function" ? autoFocus() : autoFocus === true;
}

function holdsFocus(section: HTMLElement): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || section.contains(active);
}

interface FocusRefs {
  section: RefObject<HTMLElement | null>;
  note: RefObject<HTMLInputElement | null>;
}

/** The focus rules of the header comment: on a new Ask (with
 * `autoFocus`), and on a change of stage (when the card, or nothing, has
 * the focus). */
function useCardFocus(refs: FocusRefs, key: string, stage: AskCardState["stage"], autoFocus: AskCardProps["autoFocus"]): void {
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    const section = refs.section.current;
    const fresh = last.current !== key;
    last.current = key;
    if (section === null) return;
    const take = fresh ? wantsFocus(autoFocus) : holdsFocus(section);
    if (!take) return;
    const field = stage === "note" ? refs.note.current : null;
    (field ?? section).focus();
  }, [key, stage]);
}

/** Did the card have the focus when this render began? Read before the
 * render's changes reach the page, where a focused button may go away. */
function useHeldFocus(section: RefObject<HTMLElement | null>): RefObject<boolean> {
  const held = useRef(false);
  const root = section.current;
  held.current = root !== null && root.contains(document.activeElement);
  return held;
}

function onPage(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body;
}

/** While an option button has the focus, the focus goes with the mark. */
function followMark(root: HTMLElement): void {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !root.contains(active) || !active.classList.contains("r4-ask-option")) return;
  const marked = root.querySelector<HTMLElement>(".r4-ask-option.r4-selected");
  if (marked !== null && marked !== active) marked.focus();
}

/** After a render: the focus goes to Confirm when a click asked for it;
 * it returns to the section when the render took away the button that
 * had it; else it follows the mark among the option buttons. */
function useMarkFocus(section: RefObject<HTMLElement | null>, toConfirm: RefObject<boolean>): void {
  const held = useHeldFocus(section);
  useEffect(() => {
    const root = section.current;
    if (root === null) return;
    if (toConfirm.current) {
      toConfirm.current = false;
      root.querySelector<HTMLElement>('[data-action="confirm"]')?.focus();
      return;
    }
    if (held.current && onPage()) {
      root.focus();
      return;
    }
    followMark(root);
  });
}

function inNoteField(event: KeyboardEvent<HTMLElement>): boolean {
  return event.target instanceof HTMLInputElement && event.key !== "Enter" && event.key !== "Escape";
}

/** Enter or Space on a button is that button's click, but not on an
 * option button in the note stage: its click changes nothing there, and
 * the keys line says that Enter sends. */
function leftToButton(event: KeyboardEvent<HTMLElement>, stage: AskCardState["stage"]): boolean {
  if (!isButtonActivation(event)) return false;
  const onOption = event.target instanceof Element && event.target.closest(".r4-ask-option") !== null;
  return !(stage === "note" && onOption);
}

export function AskCard(props: AskCardProps): ReactElement {
  const { sid, ask, send } = props;
  const now = props.now ?? Date.now;
  const sectionRef = useRef<HTMLElement>(null);
  const noteRef = useRef<HTMLInputElement>(null);
  const toConfirm = useRef(false);
  const noteId = useId();
  const [owned, setOwned] = useState<OwnedState | undefined>(undefined);
  const key = `${sid}\u0000${ask.id}`;
  const cardState = cardOf(owned, sid, ask, useShownAt(key, now));
  const setState = (card: AskCardState): void => setOwned({ sid, card });

  useCardFocus({ section: sectionRef, note: noteRef }, key, cardState.stage, props.autoFocus);
  useMarkFocus(sectionRef, toConfirm);

  function apply(result: AskKeyResult): void {
    if (result.state !== cardState) setState(result.state);
    if (result.effect) send(askCommand(sid, ask, result.effect));
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (isComposing(event.nativeEvent) || leftToButton(event, cardState.stage) || inNoteField(event)) return;
    const result = askCardKey(cardState, ask, keyOf(event), now());
    if (result.used) event.preventDefault();
    apply(result);
  }

  const actions: CardActions = {
    pick(optionId) {
      const result = askCardPick(cardState, ask, optionId);
      toConfirm.current = result.used && result.effect === undefined && cardState.stage === "choose";
      apply(result);
    },
    mark: (optionId) => apply({ state: askCardMark(cardState, ask, optionId), used: true }),
    press: (pressed) => apply(askCardPress(cardState, ask, { key: pressed })),
    openNote: () => apply({ state: askCardOpenNote(cardState, ask), used: true }),
    noteText: (text) => apply({ state: askCardNoteText(cardState, text), used: true }),
  };

  return (
    <section
      ref={sectionRef}
      className={`r4-ask r4-ask-${ask.kind}`}
      role="group"
      aria-label={askCardLabel(ask)}
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      <div className="r4-ask-kind">{askKindLabel(ask)}</div>
      <div className="r4-ask-title">
        {props.origin ? `from ${props.origin} › ` : ""}
        {ask.prompt}
      </div>
      {ask.preview && ask.preview !== ask.prompt ? <pre className="r4-ask-preview">{ask.preview}</pre> : null}
      {ask.reason ? <p className="r4-ask-reason">{ask.reason}</p> : null}
      <StageView ask={ask} state={cardState} actions={actions} noteId={noteId} noteRef={noteRef} />
      <p className="r4-ask-keys">{askCardKeys(cardState, ask)}</p>
      <p className="r4-ask-hint" role="status">
        {cardState.hint ?? ""}
      </p>
    </section>
  );
}
