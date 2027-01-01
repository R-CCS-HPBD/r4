/**
 * The dock's controller (lane UX-S3): the dock state of one session and
 * the pure modules of `../dock` put together. Framework-free, like
 * `runtime.ts`: the app hands in the ports and `onChange`, and asks for
 * the face to draw.
 *
 *   view changed  → sync(view, env)        who has the keys
 *   a key         → key(view, chord)       true: the dock used it
 *   Ctrl+G        → next(view)             the next Ask, or back to the composer
 *   a Needs you   → open(view, id)         that Ask's card (lane UX-S4's list)
 *   /rewind       → openRewind(view)       the rewind card (gap C5)
 *   a paste       → paste(text)
 *   a frame       → face(view)             what `composeScreen` draws
 *
 * The rewind card (`../dock/rewind.ts`) is a local Ask the controller
 * holds: it comes first in the list the dock works on, Esc closes it at
 * once (nothing to reject), and a pick calls `ports.rewindTo(turnId)`,
 * then `ports.setDraft(prompt)`; a failure is a toast. It opens with no
 * prompt picked (2026-12-25): Enter says to pick one, a digit picks, and
 * any other typed character closes the card and starts the draft.
 *
 * 2026-12-30 (UX review, decision D1):
 * - The Asks are shaped first (`../dock/shape.ts`): a plan lists its
 *   narrowest answer first and shows the plan.
 * - A key that answers nothing is a toast naming the keys that do
 *   (`KeyResult.hint`).
 * - A card that took the keys by itself is guarded (`../dock/guard.ts`):
 *   what was typed as it appeared goes to the composer's draft and the
 *   card gives the keys back (it is then the one row, ^G opens it); Enter,
 *   Esc and Tab are dropped with a toast. A card the user opened (Ctrl+G,
 *   a Needs you row, /rewind) has no guard.
 * - A hint is true for one stage of one card: it goes (`ports.clearToast`)
 *   when the stage, the card or the note's text changes, so the footer
 *   never names the keys of a stage that is over.
 * - A paste is typed text: under the guard it goes to the draft like a
 *   typed character; on the choices or a confirm it gets the hint; on the
 *   rewind card it starts the message. It is never dropped in silence.
 * 2027-01-01 (the verifier's finding on D1: `please wait` + Enter approved
 * once, the Enter answering the preselected row):
 * - After a letter (or a paste) that answered nothing, Enter answers
 *   nothing until an explicit choice or `REFUSED_MS` with no key, and a
 *   digit at typing speed is part of the sentence (`../dock/refused.ts`).
 *   The composer stays closed under a focused card, as before: the text is
 *   not kept, and the hint says so.
 * - `open(view, id, grant)`: the Tasks list's digit of a standing grant
 *   opens the card on that grant's own question (`confirm` with `pending`).
 */

import { type Ask, type SessionView, openAsks, userTurns } from "../../../../r4-console-core/src/view/index";
import {
  CONFIRM_HINT,
  DRAFT_KEPT,
  GUARD_HINT,
  GUARD_MS,
  type DockEffect,
  type DockEnv,
  type DockFace,
  type DockPorts,
  type DockState,
  type Guard,
  type KeyResult,
  type RefusedKey,
  NONE_SELECTED,
  REWIND_NONE,
  REWIND_PICK,
  REWIND_UNSUPPORTED,
  answerCalls,
  dockFace,
  dockKey,
  focusAsk,
  focusNext,
  guardKey,
  guardStart,
  guardedKey,
  initialDock,
  chooseHint,
  isRewind,
  isShellChord,
  isStanding,
  notePaste,
  planDraft,
  planEditAnswer,
  refusedAfter,
  refusedHint,
  refusedKey,
  released,
  rewindAsk,
  runCalls,
  shapeAsk,
  syncDock,
} from "../dock";
import { userLine } from "../thread/local-rows";

/** The character a chord types; "" for a key that types none. */
function typedText(chord: string): string {
  if (chord === "space") return " ";
  return [...chord].length === 1 ? chord : "";
}

/** The hint of the last key no longer describes the card: another card,
 * another stage, or the note it asked for has text. */
function hintStale(before: DockState, after: DockState): boolean {
  return before.focus !== after.focus || before.stage !== after.stage || before.note !== after.note;
}

/** The card of `ask` on the question of its standing grant `grant`;
 * `state` itself when the card is not open or `grant` is no such option. */
function onGrant(state: DockState, ask: Ask | undefined, grant: string | undefined): DockState {
  const index = ask?.options.findIndex((option) => option.id === grant) ?? -1;
  if (!ask || state.focus !== ask.id || index < 0 || !isStanding(ask, grant)) return state;
  return { ...state, stage: "confirm", pending: grant as string, selected: index, note: "" };
}

export class DockController {
  private state: DockState = initialDock();
  private rewind: Ask | undefined;
  /** Set while the focused card is one that took the keys by itself. */
  private guard: Guard | undefined;
  /** The guard gave the keys back in this frame: the composer is focused
   * only in the next one, so what is typed until then is still kept here. */
  private handover = false;
  /** The hint on screen, while it still describes the card. */
  private hinted: string | undefined;
  /** When the last typed character was refused on this card's stage
   * (`../dock/refused.ts`); undefined: none since an explicit choice. */
  private refusedAt: number | undefined;

  /** `guardMs`: how long a card that arrived refuses keys as answers; 0
   * (or a shell with no clock port) switches the guard off. */
  constructor(
    private readonly ports: DockPorts,
    private readonly onChange: () => void = () => {},
    private readonly guardMs: number = GUARD_MS,
  ) {}

  /** The card of an Ask has the keys: the composer must not be focused. */
  hasFocus(): boolean {
    return this.state.focus !== undefined;
  }

  /** Keys still go through `key`: a card has them, or the guard gave them
   * back and the composer does not have them yet. */
  takesKeys(): boolean {
    return this.hasFocus() || this.handover;
  }

  face(view: SessionView): DockFace {
    return dockFace(this.state, this.asks(view));
  }

  /** The view changed (or the draft became empty or not). */
  sync(view: SessionView, env: DockEnv): void {
    const before = this.state.focus;
    this.handover = false;
    this.set(syncDock(this.state, this.asks(view), env));
    if (this.state.focus !== before) this.guard = this.arrived();
  }

  /** Ctrl+G. False: no Ask is open. */
  next(view: SessionView): boolean {
    const open = this.asks(view);
    this.guard = undefined;
    this.set(focusNext(this.state, open));
    return open.length > 0;
  }

  /** Open the card of the Ask `id`. False: no such Ask is open. `grant`:
   * the id of a standing grant the user pressed the digit of elsewhere
   * (the Tasks list): the card opens on that grant's own question, so one
   * Enter confirms and Esc shows the choices. */
  open(view: SessionView, id: string, grant?: string): boolean {
    const open = this.asks(view);
    const ask = open.find((one) => one.id === id);
    if (this.state.focus !== id) this.guard = undefined;
    this.set(onGrant(focusAsk(this.state, open, id), ask, grant));
    return ask !== undefined;
  }

  /** The rewind card: the session's prompts, newest first (gap C5). False,
   * with a toast: the shell cannot rewind, or there is no prompt. */
  openRewind(view: SessionView): boolean {
    if (!this.ports.rewindTo) return this.refuse(REWIND_UNSUPPORTED);
    // A `!command` is listed as the user typed it, not as the message its
    // result was sent in (UX review 2026-12-30, rubric-15).
    const prompts = userTurns(view).map((turn) => ({ ...turn, text: userLine(turn.text) }));
    const ask = rewindAsk(prompts, view.session.id, Date.now());
    if (!ask) return this.refuse(REWIND_NONE);
    this.rewind = ask;
    this.guard = undefined;
    this.set({ ...focusAsk({ ...this.state, focus: undefined }, [ask], ask.id), selected: NONE_SELECTED });
    return true;
  }

  /** One key. True: the dock used it. The answer goes out before the
   * state is set, so the view the next `sync` reads has the Ask closed.
   * A key meant for a card whose Ask closed since the last frame (the
   * turn stopped, it expired) gives the keys back and is used up, unless
   * it is a shell chord: Enter must never reach the composer as a key (a
   * typed character is kept in the draft). */
  key(view: SessionView, chord: string): boolean {
    if (this.state.focus === undefined) return this.handover && this.typedOn(chord);
    if (isRewind(this.state.focus)) return this.rewindKey(chord);
    const ask = this.asks(view).find((candidate) => candidate.id === this.state.focus);
    if (!ask) return this.closed(chord);
    if (this.guarded(chord) || this.heldBack(ask, chord)) return true;
    return this.apply(dockKey(this.state, ask, chord), ask, chord);
  }

  /** Carry out what a key asked for: the answer, the state, the hint. */
  private apply(result: KeyResult, ask: Ask, chord: string): boolean {
    if (result.effect) this.answer(ask, result.effect);
    this.set(result.state);
    if (result.hint !== undefined) this.hint(result.hint);
    this.noteRefused({ typed: typedText(chord), hinted: result.hint !== undefined, used: result.used });
    return result.used;
  }

  private noteRefused(key: RefusedKey): void {
    this.refusedAt = this.locks() ? refusedAfter(this.refusedAt, key, this.clock()) : undefined;
  }

  private clock(): number {
    return this.ports.now?.() ?? Date.now();
  }

  /** Enter would allow something here: the choices, or the question of
   * a standing grant. (On `reject?` / `revise?` it only refuses.) */
  private locks(): boolean {
    const { focus, stage, pending } = this.state;
    return focus !== undefined && (stage === "choose" || (stage === "confirm" && pending !== undefined));
  }

  /** Enter, or a digit at typing speed, after a refused letter answers
   * nothing (`../dock/refused.ts`); the hint names what does. */
  private heldBack(ask: Ask, chord: string): boolean {
    const at = this.clock();
    if (!this.locks() || !refusedKey(this.refusedAt, chord, at)) return false;
    this.refusedAt = at;
    this.hint(refusedHint(ask, this.state.stage === "confirm", this.ports.width?.()));
    return true;
  }

  /** One line for a key (or a paste) that answered nothing. It is shown
   * until the card moves on (`set`). */
  private hint(text: string): void {
    this.hinted = text;
    this.ports.toast(text);
  }

  /** The guard of a card that just took the keys by itself; undefined
   * where the shell gave no clock, or the guard is switched off. */
  private arrived(): Guard | undefined {
    const now = this.ports.now;
    if (this.state.focus === undefined || !now || this.guardMs <= 0) return undefined;
    return guardStart(now(), this.ports.lastKeyAt?.());
  }

  /** True: the key came too soon after the card to be an answer, and was
   * dealt with here. */
  private guarded(chord: string): boolean {
    const now = this.ports.now;
    if (!this.guard || !now) return false;
    const verdict = guardKey(this.guard, now(), this.guardMs);
    this.guard = verdict.guard;
    const kind = verdict.guarded ? guardedKey(chord) : "pass";
    if (kind === "pass") return false;
    if (kind === "compose" && this.toDraft(typedText(chord))) this.handOver();
    else this.hint(GUARD_HINT);
    return true;
  }

  private handOver(): void {
    this.handover = true;
    this.set(released(this.state));
  }

  /** A key after the guard gave the keys back, before the composer has
   * them: a character joins the draft; Enter and the like do nothing (the
   * composer could not have taken them either). A shell chord is the
   * shell's. */
  private typedOn(chord: string): boolean {
    if (isShellChord(chord)) return false;
    this.toDraft(typedText(chord));
    return true;
  }

  /** Append typed text to the composer's draft. False: no composer. */
  private toDraft(text: string): boolean {
    const { setDraft, draft } = this.ports;
    if (!setDraft || text === "") return false;
    setDraft(`${draft?.() ?? ""}${text}`);
    return true;
  }

  /** A paste. True: the dock dealt with it (a card has the keys, or the
   * guard just gave them back). It is never dropped in silence: a note
   * takes it; the rewind card closes and it starts the message; under the
   * guard it joins the draft like typed text; on the choices or a confirm
   * it gets the hint that names the keys. `view`: where the card's Ask is
   * read from (absent: the hint names no digits). */
  paste(text: string, view?: SessionView): boolean {
    if (this.state.focus === undefined) return this.handover && this.toDraft(text);
    if (this.state.stage === "note") this.set(notePaste(this.state, text));
    else if (isRewind(this.state.focus)) this.pasteOnRewind(text);
    else if (!this.pasteGuarded(text)) this.pasteRefused(view);
    return true;
  }

  /** A paste on the choices or a confirm: the hint, and Enter waits. */
  private pasteRefused(view: SessionView | undefined): void {
    this.hint(this.pasteHint(view));
    if (this.locks()) this.refusedAt = this.clock();
  }

  private pasteOnRewind(text: string): void {
    if (text === "" || !this.ports.setDraft) return;
    this.closeRewind();
    this.ports.setDraft(text);
  }

  /** True: the paste came as the card appeared and is now in the draft. */
  private pasteGuarded(text: string): boolean {
    const now = this.ports.now;
    if (!this.guard || !now) return false;
    const verdict = guardKey(this.guard, now(), this.guardMs);
    this.guard = verdict.guard;
    if (!verdict.guarded || !this.toDraft(text)) return false;
    this.handOver();
    return true;
  }

  private pasteHint(view: SessionView | undefined): string {
    const ask = view ? this.asks(view).find((one) => one.id === this.state.focus) : undefined;
    return this.state.stage === "confirm" || !ask ? CONFIRM_HINT : chooseHint(ask);
  }

  /** An answer goes to the bridge; `edit the request` of a plan also puts
   * the request in the composer (`../dock/plan-edit.ts`). */
  private answer(ask: Ask, effect: DockEffect): void {
    const edit = planEditAnswer(ask, effect);
    runCalls(answerCalls(ask, edit ?? effect), this.ports);
    if (edit === undefined) return;
    const draft = this.ports.draft?.() ?? "";
    this.ports.setDraft?.(planDraft(ask, draft));
    if (draft.trim() !== "") this.ports.toast(DRAFT_KEPT);
  }

  private asks(view: SessionView): Ask[] {
    const edit = this.ports.setDraft !== undefined;
    const open = openAsks(view).map((ask) => shapeAsk(ask, view, { edit }));
    return this.rewind ? [this.rewind, ...open] : open;
  }

  private refuse(text: string): boolean {
    this.ports.toast(text);
    return false;
  }

  private rewindKey(chord: string): boolean {
    const ask = this.rewind;
    if (!ask || chord === "escape") return this.closeRewind();
    if (chord === "enter" && this.state.selected === NONE_SELECTED) return !this.refuse(REWIND_PICK);
    const typed = typedText(chord);
    if (typed !== "") return this.rewindTyped(ask, typed);
    const result = dockKey(this.state, ask, chord);
    const turnId = result.effect?.kind === "answer" ? result.effect.optionId : undefined;
    if (turnId !== undefined) {
      this.closeRewind();
      this.rewindTo(turnId);
      return true;
    }
    this.set(result.state);
    if (result.hint !== undefined) this.hint(result.hint);
    return result.used;
  }

  /** A typed character on the rewind card: the digit of a prompt picks it
   * (Enter still rewinds); anything else is the start of a message. */
  private rewindTyped(ask: Ask, typed: string): boolean {
    const index = /^[1-9]$/u.test(typed) ? Number(typed) - 1 : -1;
    if (index >= 0 && index < ask.options.length) {
      this.set({ ...this.state, selected: index });
      return true;
    }
    this.closeRewind();
    this.ports.setDraft?.(typed);
    return true;
  }

  private rewindTo(turnId: string): void {
    const { rewindTo, setDraft } = this.ports;
    if (!rewindTo) return;
    rewindTo(turnId).then(
      (text) => setDraft?.(userLine(text)),
      (error: unknown) => this.ports.toast(`rewind failed: ${error instanceof Error ? error.message : String(error)}`),
    );
  }

  private closeRewind(): boolean {
    this.rewind = undefined;
    this.set(released(this.state));
    return true;
  }

  private closed(chord: string): boolean {
    this.set(released(this.state));
    if (isShellChord(chord)) return false;
    this.toDraft(typedText(chord));
    return true;
  }

  private set(next: DockState): void {
    if (next === this.state) return;
    if (hintStale(this.state, next)) this.refusedAt = undefined;
    if (this.hinted !== undefined && hintStale(this.state, next)) this.dropHint();
    this.state = next;
    this.onChange();
  }

  private dropHint(): void {
    const text = this.hinted;
    this.hinted = undefined;
    if (text !== undefined) this.ports.clearToast?.(text);
  }
}
