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
 * then `ports.setDraft(prompt)`; a failure is a toast.
 */

import { type Ask, type SessionView, openAsks, userTurns } from "../../../../r4-console-core/src/view/index";
import {
  type DockEnv,
  type DockFace,
  type DockPorts,
  type DockState,
  REWIND_NONE,
  REWIND_UNSUPPORTED,
  answerCalls,
  dockFace,
  dockKey,
  focusAsk,
  focusNext,
  initialDock,
  isRewind,
  isShellChord,
  notePaste,
  released,
  rewindAsk,
  runCalls,
  syncDock,
} from "../dock";

export class DockController {
  private state: DockState = initialDock();
  private rewind: Ask | undefined;

  constructor(
    private readonly ports: DockPorts,
    private readonly onChange: () => void = () => {},
  ) {}

  /** The card of an Ask has the keys: the composer must not be focused. */
  hasFocus(): boolean {
    return this.state.focus !== undefined;
  }

  face(view: SessionView): DockFace {
    return dockFace(this.state, this.asks(view));
  }

  /** The view changed (or the draft became empty or not). */
  sync(view: SessionView, env: DockEnv): void {
    this.set(syncDock(this.state, this.asks(view), env));
  }

  /** Ctrl+G. False: no Ask is open. */
  next(view: SessionView): boolean {
    const open = this.asks(view);
    this.set(focusNext(this.state, open));
    return open.length > 0;
  }

  /** Open the card of the Ask `id`. False: no such Ask is open. */
  open(view: SessionView, id: string): boolean {
    const open = this.asks(view);
    this.set(focusAsk(this.state, open, id));
    return open.some((ask) => ask.id === id);
  }

  /** The rewind card: the session's prompts, newest first (gap C5). False,
   * with a toast: the shell cannot rewind, or there is no prompt. */
  openRewind(view: SessionView): boolean {
    if (!this.ports.rewindTo) return this.refuse(REWIND_UNSUPPORTED);
    const ask = rewindAsk(userTurns(view), view.session.id, Date.now());
    if (!ask) return this.refuse(REWIND_NONE);
    this.rewind = ask;
    this.set(focusAsk({ ...this.state, focus: undefined }, [ask], ask.id));
    return true;
  }

  /** One key. True: the dock used it. The answer goes out before the
   * state is set, so the view the next `sync` reads has the Ask closed.
   * A key meant for a card whose Ask closed since the last frame (the
   * turn stopped, it expired) gives the keys back and is used up, unless
   * it is a shell chord: Enter or `y` must never reach the composer. */
  key(view: SessionView, chord: string): boolean {
    if (this.state.focus === undefined) return false;
    if (isRewind(this.state.focus)) return this.rewindKey(chord);
    const ask = openAsks(view).find((candidate) => candidate.id === this.state.focus);
    if (!ask) return this.closed(chord);
    const result = dockKey(this.state, ask, chord);
    if (result.effect) runCalls(answerCalls(ask, result.effect), this.ports);
    this.set(result.state);
    return result.used;
  }

  /** A paste. True: the card has the keys (the paste is not the composer's). */
  paste(text: string): boolean {
    if (!this.hasFocus()) return false;
    this.set(notePaste(this.state, text));
    return true;
  }

  private asks(view: SessionView): Ask[] {
    const open = openAsks(view);
    return this.rewind ? [this.rewind, ...open] : open;
  }

  private refuse(text: string): boolean {
    this.ports.toast(text);
    return false;
  }

  private rewindKey(chord: string): boolean {
    const ask = this.rewind;
    if (!ask || chord === "escape") return this.closeRewind();
    const result = dockKey(this.state, ask, chord);
    const turnId = result.effect?.kind === "answer" ? result.effect.optionId : undefined;
    if (turnId !== undefined) {
      this.closeRewind();
      this.rewindTo(turnId);
      return true;
    }
    this.set(result.state);
    return result.used;
  }

  private rewindTo(turnId: string): void {
    const { rewindTo, setDraft } = this.ports;
    if (!rewindTo) return;
    rewindTo(turnId).then(
      (text) => setDraft?.(text),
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
    return !isShellChord(chord);
  }

  private set(next: DockState): void {
    if (next === this.state) return;
    this.state = next;
    this.onChange();
  }
}
