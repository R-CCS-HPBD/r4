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
 *   a paste       → paste(text)
 *   a frame       → face(view)             what `composeScreen` draws
 */

import { type SessionView, openAsks } from "../../../../r4-console-core/src/view/index";
import {
  type DockEnv,
  type DockFace,
  type DockPorts,
  type DockState,
  answerCalls,
  dockFace,
  dockKey,
  focusAsk,
  focusNext,
  initialDock,
  isShellChord,
  notePaste,
  released,
  runCalls,
  syncDock,
} from "../dock";

export class DockController {
  private state: DockState = initialDock();

  constructor(
    private readonly ports: DockPorts,
    private readonly onChange: () => void = () => {},
  ) {}

  /** The card of an Ask has the keys: the composer must not be focused. */
  hasFocus(): boolean {
    return this.state.focus !== undefined;
  }

  face(view: SessionView): DockFace {
    return dockFace(this.state, openAsks(view));
  }

  /** The view changed (or the draft became empty or not). */
  sync(view: SessionView, env: DockEnv): void {
    this.set(syncDock(this.state, openAsks(view), env));
  }

  /** Ctrl+G. False: no Ask is open. */
  next(view: SessionView): boolean {
    const open = openAsks(view);
    this.set(focusNext(this.state, open));
    return open.length > 0;
  }

  /** Open the card of the Ask `id`. False: no such Ask is open. */
  open(view: SessionView, id: string): boolean {
    const open = openAsks(view);
    this.set(focusAsk(this.state, open, id));
    return open.some((ask) => ask.id === id);
  }

  /** One key. True: the dock used it. The answer goes out before the
   * state is set, so the view the next `sync` reads has the Ask closed.
   * A key meant for a card whose Ask closed since the last frame (the
   * turn stopped, it expired) gives the keys back and is used up, unless
   * it is a shell chord: Enter or `y` must never reach the composer. */
  key(view: SessionView, chord: string): boolean {
    if (this.state.focus === undefined) return false;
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
