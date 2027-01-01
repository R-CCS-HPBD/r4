/**
 * Looks at conversations the user has not opened, one at a time, so that
 * the list can say which of them wait for the user (UX review 2026-12-30,
 * web-next-persona-10: the server's list has no such mark).
 *
 * No stream is held for this. A look opens the conversation's stream,
 * waits until its state has arrived, and closes it; the store keeps the
 * view, so the row keeps its count and question. At rest a page therefore
 * holds one stream at most (the conversation on screen), and one more for
 * the moment of a look. A browser gives one origin six connections over
 * HTTP/1.1 (`r4 web`): streams held for the list used them up with two
 * tabs open, and nothing could be sent.
 *
 * - `want(sids)`: the conversations to look at. One that is new is looked
 *   at now; all of them again every `repeatMs`.
 * - Nothing is looked at while the page is hidden; `wake()` (the page is
 *   visible again) looks at all of them.
 * - The conversation on screen and one whose stream is open already are
 *   not looked at, and a look never closes the stream of the conversation
 *   on screen (the user opened it meanwhile: the stream is the page's).
 * - `stop()` ends the look under way and forgets everything; `want` starts
 *   again.
 *
 * What a look found stays until the next look: an answer given elsewhere
 * shows after `repeatMs` at the latest.
 */

import { sessionView } from "../ui";
import type { ConsoleStore } from "../ui";
import { awaitsSnapshot } from "./thread";

export interface PeekTiming {
  /** How long a stream stays open after its state arrived (ops that
   * follow a resume come right after the stream opens). */
  settleMs: number;
  /** A look that got no state ends after this. */
  timeoutMs: number;
  /** Every conversation wanted is looked at again after this. */
  repeatMs: number;
}

export const PEEK_TIMING: PeekTiming = { settleMs: 500, timeoutMs: 8000, repeatMs: 30_000 };

export interface PeekHost {
  /** The conversation on screen. */
  current: () => string | undefined;
  /** Is the page visible? */
  visible: () => boolean;
}

export interface Peeker {
  want: (sids: readonly string[]) => void;
  wake: () => void;
  stop: () => void;
}

type Timer = ReturnType<typeof setTimeout>;

function streamOf(store: ConsoleStore, sid: string): string | undefined {
  const streams = store.getState().streams;
  return Object.hasOwn(streams, sid) ? streams[sid] : undefined;
}

/** Has the stream of `sid` brought the conversation's state? */
function arrived(store: ConsoleStore, sid: string): boolean {
  return streamOf(store, sid) === "open" && !awaitsSnapshot(sessionView(store.getState().view, sid));
}

/**
 * One look at `sid`: open, wait, close. Ends `settleMs` after the state
 * arrived, when the stream closed by itself, or after `timeoutMs`; `done`
 * is then called once. The stream is left open when `keep()` (it is the
 * page's now). Returns the function that ends the look without `done`.
 */
function look(store: ConsoleStore, sid: string, timing: PeekTiming, keep: () => boolean, done: () => void): () => void {
  let settle: Timer | undefined;
  let over = false;
  const end = (): boolean => {
    if (over) return false;
    over = true;
    clearTimeout(settle);
    clearTimeout(limit);
    unsubscribe();
    if (!keep()) store.close(sid);
    return true;
  };
  const finish = (): void => {
    if (end()) done();
  };
  const check = (): void => {
    if (streamOf(store, sid) === "closed") finish();
    else if (settle === undefined && arrived(store, sid)) settle = setTimeout(finish, timing.settleMs);
  };
  const limit = setTimeout(finish, timing.timeoutMs);
  const unsubscribe = store.subscribe(check);
  store.open(sid);
  check();
  return () => void end();
}

export function createPeeker(store: ConsoleStore, host: PeekHost, timing: PeekTiming = PEEK_TIMING): Peeker {
  let wanted: readonly string[] = [];
  let queue: string[] = [];
  let cancel: (() => void) | undefined;
  let repeat: Timer | undefined;

  function enqueue(sids: readonly string[]): void {
    for (const sid of sids) if (!queue.includes(sid)) queue.push(sid);
  }

  function again(): void {
    repeat = undefined;
    enqueue(wanted);
    next();
  }

  /** Is there nothing to look at for `sid`: it is on screen, or its
   * stream is open already? */
  function followed(sid: string): boolean {
    const stream = streamOf(store, sid);
    return sid === host.current() || (stream !== undefined && stream !== "closed");
  }

  function next(): void {
    if (cancel !== undefined || !host.visible()) return;
    queue = queue.filter((sid) => !followed(sid));
    const sid = queue.shift();
    if (sid === undefined) {
      if (wanted.length > 0) repeat ??= setTimeout(again, timing.repeatMs);
      return;
    }
    // A look can end at once (a stream that closes as it opens): `cancel`
    // is then the next look's, set by the `next()` below.
    let ended = false;
    const end = look(store, sid, timing, () => sid === host.current(), () => {
      ended = true;
      cancel = undefined;
      next();
    });
    if (!ended) cancel = end;
  }

  function want(sids: readonly string[]): void {
    const fresh = sids.filter((sid) => !wanted.includes(sid));
    wanted = [...sids];
    queue = queue.filter((sid) => wanted.includes(sid));
    enqueue(fresh);
    next();
  }

  function wake(): void {
    enqueue(wanted);
    next();
  }

  function stop(): void {
    cancel?.();
    cancel = undefined;
    clearTimeout(repeat);
    repeat = undefined;
    wanted = [];
    queue = [];
  }

  return { want, wake, stop };
}
