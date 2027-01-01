/**
 * The Ask card's behaviour. Pure.
 *
 * The rules (task D-25 "Require an explicit web approval selection", and
 * the UX review 2026-12-30, web-next-rubric-08/09/10/11 and
 * web-next-persona-05):
 * - No option is marked before the user marks one (`NO_SELECTION`): Enter
 *   on a fresh card answers nothing and says so. A digit, an arrow, a
 *   click or the focus on an option marks it.
 * - A card is never answered by a key meant for something else: a key in
 *   the first ASK_GUARD_MS after the card appeared, or in a burst of keys
 *   that began in that time, is not an answer. No letter answers a card.
 * - A key the card has no use for shows a one-line hint that names the
 *   keys that answer; it is never swallowed without a word.
 * - A standing grant ("always …", autopilot, auto-approve) is never sent
 *   by its digit or by one click: those only mark it, and Enter (or the
 *   card's Confirm button) sends it.
 * - Tab is never the card's key: it moves the focus, and never the mark
 *   from one option to another.
 * - A note is typed in a text field under the options, opened by the
 *   card's "Add a note" button; the field's label names the answer the
 *   note goes with, and Enter sends exactly that answer, never an answer
 *   the user did not mark.
 * - Escape asks before it refuses or dismisses.
 */

import type { Ask } from "../core";
import {
  ASK_BURST_MS,
  ASK_GUARD_HINT,
  ASK_GUARD_MS,
  ASK_NOTE_HINT,
  ASK_NOTE_KEYS,
  ASK_NOTE_UNMARKED_HINT,
  ASK_NOTE_UNMARKED_KEYS,
  ASK_UNMARKED_HINT,
  type AskCardState,
  type AskEffect,
  type AskKeyResult,
  type AskStage,
  type Command,
  type KeyPress,
  isChord,
  NO_SELECTION,
  NOTE_MAX,
} from "../types";

type AskOption = Ask["options"][number];

/** `note` for an Ask with no option (it is answered by text), else `choose`. */
export function startStage(ask: Pick<Ask, "options">): AskStage {
  return ask.options.length === 0 ? "note" : "choose";
}

/** A note can go with the answer: a question (its note travels with the
 * answer), or another kind whose emitter allows one. Never an approval:
 * its route carries the decision alone, so a note would be thrown away. */
export function noteAllowed(ask: Pick<Ask, "kind" | "allowNote">): boolean {
  if (ask.kind === "approval") return false;
  return ask.allowNote || ask.kind === "question";
}

const STANDING_ID = /(^|[_-])(always|auto|autopilot)($|[_-])/i;
const STANDING_LABEL = /\b(always|autopilot|auto-approve)\b/i;

/** True for an option that keeps answering after this Ask ("always for
 * this tool in this session", auto-approve, a plan's "switch to autopilot
 * and run"): its id has the part `always`, `auto` or `autopilot` (parts
 * are divided by `_` or `-`: `always`, `auto_approve`, `execute_auto`), or
 * its label has the word `always`, `autopilot` or `auto-approve`. */
export function isStandingGrant(option: Pick<AskOption, "id" | "label">): boolean {
  return STANDING_ID.test(option.id) || STANDING_LABEL.test(option.label);
}

/** True while the user has marked no option (`NO_SELECTION`). */
export function nothingMarked(state: Pick<AskCardState, "selected">, ask: Pick<Ask, "options">): boolean {
  return ask.options[state.selected] === undefined;
}

/** Where Tab enters the options while none is marked (the option that
 * takes the focus is then marked): `once` when there is one, else the
 * first option that is no standing grant, else the first. Never the
 * card's first mark: a fresh card marks nothing (`NO_SELECTION`). */
export function startSelected(ask: Pick<Ask, "options">): number {
  const once = ask.options.findIndex((option) => option.id === "once");
  if (once >= 0) return once;
  return Math.max(0, ask.options.findIndex((option) => !isStandingGrant(option)));
}

/** `state` itself when it belongs to `ask` (`state.askId === ask.id`);
 * otherwise a fresh state for a card that appeared at `now` (epoch
 * milliseconds): `{ askId: ask.id, stage: startStage(ask), selected:
 * NO_SELECTION, note: "", guardUntil: now + ASK_GUARD_MS }` (no `pending`,
 * no `hint`). */
export function askCardFor(state: AskCardState | undefined, ask: Ask, now: number): AskCardState {
  if (state?.askId === ask.id) return state;
  return { askId: ask.id, stage: startStage(ask), selected: NO_SELECTION, note: "", guardUntil: now + ASK_GUARD_MS };
}

/** What Escape does to the Ask, as a word for the card's texts. */
function refusal(ask: Pick<Ask, "kind">): "refuse" | "dismiss" {
  return ask.kind === "approval" ? "refuse" : "dismiss";
}

function digits(count: number): string {
  return count === 1 ? "1" : `1–${count}`;
}

/** True in stage `note` of an Ask with options while no option is marked:
 * Enter sends nothing there, so neither the key line nor a hint says it does. */
function unmarkedNote(state: AskCardState, ask: Ask): boolean {
  return state.pending === undefined && ask.options.length > 0;
}

const KEYS: Readonly<Record<AskStage, (state: AskCardState, ask: Ask) => string>> = {
  choose: (_state, ask) => `${digits(ask.options.length)} answer · ↑ ↓ then Enter · Esc to ${refusal(ask)}`,
  note: (state, ask) => {
    if (ask.options.length === 0) return `Enter sends · Esc to ${refusal(ask)}`;
    return unmarkedNote(state, ask) ? ASK_NOTE_UNMARKED_KEYS : ASK_NOTE_KEYS;
  },
  confirm: (_state, ask) => `Enter ${refusal(ask) === "refuse" ? "refuses" : "dismisses"} · Esc goes back`,
};

/** The line of the card that names every key that works in its stage.
 * The same text at every width (it wraps): never fewer keys.
 * choose: `1–3 answer · ↑ ↓ then Enter · Esc to refuse` (`dismiss` for an
 * Ask that is no approval; `1` alone with one option).
 * note: ASK_NOTE_KEYS (`Enter sends · ↑ ↓ on a choice changes the answer ·
 * Esc back to the choices`); while no option is marked,
 * ASK_NOTE_UNMARKED_KEYS (`↑ ↓ on a choice marks the answer, then Enter
 * sends · Esc back to the choices`); a free answer (an Ask without
 * options): `Enter sends · Esc to dismiss`.
 * confirm: `Enter refuses · Esc goes back` (`dismisses`). */
export function askCardKeys(state: AskCardState, ask: Ask): string {
  return KEYS[state.stage](state, ask);
}

/** `Approval needed`, `Question`, else `Your answer is needed`. */
export function askKindLabel(ask: Pick<Ask, "kind">): string {
  if (ask.kind === "approval") return "Approval needed";
  return ask.kind === "question" ? "Question" : "Your answer is needed";
}

/** The card's accessible name: `Approval needed: <prompt>`. */
export function askCardLabel(ask: Pick<Ask, "kind" | "prompt">): string {
  return `${askKindLabel(ask)}: ${ask.prompt}`;
}

type KeyHandler = (state: AskCardState, ask: Ask, press: KeyPress) => AskKeyResult;

function withHint(state: AskCardState, hint: string | undefined): AskCardState {
  const { hint: _old, ...rest } = state;
  return hint === undefined ? rest : { ...rest, hint };
}

/** A key the stage has no use for: a key of one character shows the hint
 * and is used; any other key (F5, PageDown, Shift) is not the card's. */
function unassigned(state: AskCardState, ask: Ask, press: KeyPress): AskKeyResult {
  if ([...press.key].length !== 1) return { state, used: false };
  return { state: withHint(state, `That key is not an answer. ${askCardKeys(state, ask)}`), used: true };
}

/** The state is kept (a note stays on the card until the Ask closes, so a
 * send that fails loses nothing); only the hint goes. */
function effected(state: AskCardState, effect: AskEffect): AskKeyResult {
  return { state: withHint(state, undefined), used: true, effect };
}

function standingHint(option: AskOption): string {
  return `"${option.label}" is marked, not sent. Press Enter, or Confirm, to send it.`;
}

/** Digit or click on option `index` in stage `choose`. */
function pick(state: AskCardState, ask: Ask, index: number): AskKeyResult | undefined {
  const option = ask.options[index];
  if (!option) return undefined;
  if (isStandingGrant(option)) {
    return { state: withHint({ ...state, selected: index }, standingHint(option)), used: true };
  }
  return effected({ ...state, selected: index }, { kind: "answer", askId: ask.id, optionId: option.id });
}

function answerSelected(state: AskCardState, ask: Ask): AskKeyResult {
  const option = ask.options[state.selected];
  if (!option) return { state: withHint(state, ASK_UNMARKED_HINT), used: true };
  return effected(state, { kind: "answer", askId: ask.id, optionId: option.id });
}

/** The mark moves by `delta`, clamped (from no mark: to the first
 * option); in stage `note` the note goes with the newly marked option. */
function move(state: AskCardState, ask: Ask, delta: number): AskKeyResult {
  const last = Math.max(0, ask.options.length - 1);
  const current = Number.isNaN(state.selected) ? -1 : state.selected;
  const selected = Math.min(last, Math.max(0, current + delta));
  const moved = withHint({ ...state, selected }, undefined);
  const option = ask.options[selected];
  if (state.stage !== "note" || !option) return { state: moved, used: true };
  return { state: { ...moved, pending: option.id }, used: true };
}

const CHOOSE: Readonly<Record<string, KeyHandler>> = {
  ArrowUp: (state, ask) => move(state, ask, -1),
  ArrowDown: (state, ask) => move(state, ask, 1),
  Enter: answerSelected,
  Escape: (state) => ({ state: withHint({ ...state, stage: "confirm" }, undefined), used: true }),
};

function chooseKey(state: AskCardState, ask: Ask, press: KeyPress): AskKeyResult {
  const handler = Object.hasOwn(CHOOSE, press.key) ? CHOOSE[press.key] : undefined;
  if (handler) return handler(state, ask, press);
  const picked = /^[1-9]$/.test(press.key) ? pick(state, ask, Number(press.key) - 1) : undefined;
  return picked ?? unassigned(state, ask, press);
}

function noteAnswer(state: AskCardState, ask: Ask): AskKeyResult {
  const note = state.note.trim();
  if (unmarkedNote(state, ask)) {
    return { state: withHint(state, ASK_NOTE_UNMARKED_HINT), used: true };
  }
  if (state.pending === undefined && note === "") {
    return { state: withHint(state, "Type an answer first."), used: true };
  }
  const effect: AskEffect = { kind: "answer", askId: ask.id };
  if (state.pending !== undefined) effect.optionId = state.pending;
  if (note !== "") effect.note = note;
  return effected(state, effect);
}

function noteEscape(state: AskCardState, ask: Ask): AskKeyResult {
  if (ask.options.length === 0) return { state: withHint({ ...state, stage: "confirm" }, undefined), used: true };
  const { pending: _pending, ...rest } = state;
  return { state: withHint({ ...rest, stage: "choose" }, undefined), used: true };
}

const NOTE: Readonly<Record<string, KeyHandler>> = {
  ArrowUp: (state, ask) => move(state, ask, -1),
  ArrowDown: (state, ask) => move(state, ask, 1),
  Enter: noteAnswer,
  Escape: noteEscape,
};

function noteKey(state: AskCardState, ask: Ask, press: KeyPress): AskKeyResult {
  const handler = Object.hasOwn(NOTE, press.key) ? NOTE[press.key] : undefined;
  if (handler) return handler(state, ask, press);
  if ([...press.key].length !== 1) return { state, used: false };
  return { state: withHint(state, unmarkedNote(state, ask) ? ASK_NOTE_UNMARKED_HINT : ASK_NOTE_HINT), used: true };
}

const CONFIRM: Readonly<Record<string, KeyHandler>> = {
  Enter: (state, ask) => effected(state, { kind: "reject", askId: ask.id }),
  Escape: (state, ask) => ({ state: withHint({ ...state, stage: startStage(ask) }, undefined), used: true }),
};

function confirmKey(state: AskCardState, ask: Ask, press: KeyPress): AskKeyResult {
  const handler = Object.hasOwn(CONFIRM, press.key) ? CONFIRM[press.key] : undefined;
  return handler ? handler(state, ask, press) : unassigned(state, ask, press);
}

const STAGES: Readonly<Record<AskStage, KeyHandler>> = { choose: chooseKey, note: noteKey, confirm: confirmKey };

/**
 * One key on the card of `ask`, whenever it was pressed: what the card's
 * own buttons use (Confirm and Send are Enter, Back and Dismiss are
 * Escape), since a click on a labelled button is no stray key.
 *
 * Not the card's key: `{ state, used: false }` with `state` itself, when
 * `state.askId !== ask.id`, `isChord(press)` (Ctrl, Alt or Meta held), the
 * key is `Tab` (the browser moves the focus: the card is no keyboard trap
 * and never changes its stage by Tab), or the stage has no use for a key
 * that is not one character (F5, PageDown, Shift).
 * "Hint H" means `{ state: state with hint H, used: true }`, no effect.
 * An effect keeps the state (the note included) and removes the hint.
 *
 * Stage `choose`:
 * - `1` … `9`: option n (index n − 1). A standing grant
 *   (`isStandingGrant`) is only marked: `selected` n − 1 and the hint
 *   `"<label>" is marked, not sent. Press Enter, or Confirm, to send it.`
 *   Any other option is answered: `{ kind: "answer", askId, optionId }`,
 *   `selected` n − 1. No such option: the unassigned hint.
 * - `ArrowUp`, `ArrowDown`: `selected` moves by one, clamped (no wrap;
 *   from `NO_SELECTION` either arrow marks the first option); the hint
 *   goes.
 * - `Enter`: answer with the option at `selected`. None marked
 *   (`NO_SELECTION`): the hint ASK_UNMARKED_HINT, no effect.
 * - `Escape`: stage `confirm`.
 * - any other key of one character: the hint
 *   `That key is not an answer. <askCardKeys>`.
 *
 * Stage `note` (the text itself comes from the field: `askCardNoteText`):
 * - `Enter`: with `pending`: `{ kind: "answer", askId, optionId: pending }`
 *   plus `note: note.trim()` when that is not "". Without `pending`: an
 *   Ask with options (the note was opened before an option was marked):
 *   the hint ASK_NOTE_UNMARKED_HINT, no effect: a note never goes out
 *   with an answer the user did not mark. A free answer (no options):
 *   `note.trim()` not "": `{ kind: "answer", askId, note }`; "": the hint
 *   `Type an answer first.`
 * - `ArrowUp`, `ArrowDown` (they reach the card only from outside the
 *   field): `selected` moves by one, clamped, and the note now goes with
 *   that option (`pending` its id); the hint goes.
 * - `Escape`: with options: stage `choose`, `pending` removed, `note` and
 *   `selected` kept. Without options: stage `confirm`.
 * - any other key of one character: the hint ASK_NOTE_HINT; while no
 *   option is marked, ASK_NOTE_UNMARKED_HINT (Enter sends nothing there).
 *
 * Stage `confirm`:
 * - `Enter`: `{ kind: "reject", askId }`.
 * - `Escape`: stage `startStage(ask)`; the rest kept.
 * - any other key of one character: the unassigned hint.
 */
export function askCardPress(state: AskCardState, ask: Ask, press: KeyPress): AskKeyResult {
  if (state.askId !== ask.id || isChord(press) || press.key === "Tab") return { state, used: false };
  return STAGES[state.stage](state, ask, press);
}

/**
 * One key of the keyboard on the card of `ask`, pressed at `now` (epoch
 * milliseconds): `askCardPress`, behind the guard.
 *
 * While `now < state.guardUntil` a used key is part of what the user was
 * doing when the card appeared. It moves `guardUntil` to
 * `max(guardUntil, now + ASK_BURST_MS)` (the burst goes on), and an effect
 * it would have had is dropped: the result is the state as it was, with
 * that `guardUntil` and the hint ASK_GUARD_HINT, `used: true`, no effect.
 * A key that only moves the mark or changes the stage still does so.
 */
export function askCardKey(state: AskCardState, ask: Ask, press: KeyPress, now: number): AskKeyResult {
  const result = askCardPress(state, ask, press);
  if (!result.used || now >= state.guardUntil) return result;
  const guardUntil = Math.max(state.guardUntil, now + ASK_BURST_MS);
  if (result.effect) return { state: withHint({ ...state, guardUntil }, ASK_GUARD_HINT), used: true };
  return { ...result, state: { ...result.state, guardUntil } };
}

/**
 * A click on the option `optionId`.
 * Stage `choose`: as that option's digit (a standing grant is only
 * marked). Stage `note`: the note now goes with this option: `pending`
 * and `selected` are this option, nothing is sent.
 * Unknown option, or any other stage: `{ state, used: false }`.
 */
export function askCardPick(state: AskCardState, ask: Ask, optionId: string): AskKeyResult {
  const index = ask.options.findIndex((option) => option.id === optionId);
  if (index < 0 || state.askId !== ask.id) return { state, used: false };
  if (state.stage === "choose") return pick(state, ask, index) ?? { state, used: false };
  if (state.stage !== "note") return { state, used: false };
  return { state: withHint({ ...state, selected: index, pending: optionId }, undefined), used: true };
}

/** The option `optionId` is marked (it took the focus by a pointer or by
 * assistive technology; Tab reaches only the marked option, see
 * AskCard.tsx); nothing is sent. In stage `note` the note goes with it.
 * `state` itself when nothing changes. */
export function askCardMark(state: AskCardState, ask: Ask, optionId: string): AskCardState {
  const index = ask.options.findIndex((option) => option.id === optionId);
  if (index < 0 || index === state.selected || state.askId !== ask.id) return state;
  const marked = withHint({ ...state, selected: index }, undefined);
  return state.stage === "note" ? { ...marked, pending: optionId } : marked;
}

/** "Add a note": stage `note` for the option at `selected` (`pending` its
 * id; the note typed before is kept). While no option is marked the note
 * opens without `pending`: it goes with the option the user marks next,
 * and Enter sends nothing until then. `state` itself when `noteAllowed`
 * does not hold, the stage is not `choose`, or the Ask has no option. */
export function askCardOpenNote(state: AskCardState, ask: Ask): AskCardState {
  if (state.stage !== "choose" || !noteAllowed(ask) || ask.options.length === 0) return state;
  const option = ask.options[state.selected];
  const { pending: _pending, ...rest } = state;
  const opened: AskCardState = { ...rest, stage: "note" };
  return withHint(option ? { ...opened, pending: option.id } : opened, undefined);
}

/** The note field's text changed: `note` is the first NOTE_MAX code
 * points of `text`; the hint goes. */
export function askCardNoteText(state: AskCardState, text: string): AskCardState {
  return withHint({ ...state, note: [...text].slice(0, NOTE_MAX).join("") }, undefined);
}

/**
 * The command that carries out `effect` for `ask` in session `sid`.
 *
 * answer: `{ kind: "ask.answer", sid, askId: ask.id, askKind: ask.kind }`
 * plus `optionId` and `note` only when the effect has them.
 * reject: `{ kind: "ask.reject", sid, askId: ask.id, askKind: ask.kind }`.
 */
export function askCommand(sid: string, ask: Ask, effect: AskEffect): Command {
  if (effect.kind === "reject") {
    return { kind: "ask.reject", sid, askId: ask.id, askKind: ask.kind };
  }
  return {
    kind: "ask.answer",
    sid,
    askId: ask.id,
    askKind: ask.kind,
    ...(effect.optionId === undefined ? {} : { optionId: effect.optionId }),
    ...(effect.note === undefined ? {} : { note: effect.note }),
  };
}
