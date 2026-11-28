/**
 * The console's state over a Transport: ops folded by the core reducer,
 * the status of each stream, and a resync when a stream shows a gap in seq.
 * Task w1-08.
 *
 * Words. A session has a GAP when its SessionView is `stale` and its
 * `lastSeq` is greater than 0: ops were lost and only a newer snapshot
 * repairs it. A stale session with `lastSeq` 0 is not a gap: it waits for
 * the snapshot that starts every stream.
 */

import { type ViewState, applyOps, emptyViewState, expectSnapshot, sessionView } from "../core";
import type { ConsoleState, ConsoleStore, StreamStatus, Transport } from "../types";

/** `{ view: emptyViewState(), streams: {} }`. */
export function initialConsole(): ConsoleState {
  return { view: emptyViewState(), streams: {} };
}

/** The sids of `view` that have a gap, in the state's session order. */
export function gapSessions(view: ViewState): string[] {
  return view.order.filter((sid) => {
    const session = sessionView(view, sid);
    return session !== undefined && session.stale && session.lastSeq > 0;
  });
}

/**
 * Fold `ops` with the core's `applyOps`.
 *
 * Returns the new state (the SAME object when the view did not change) and
 * `gaps`: the sids that have a gap after the ops and did not have one
 * before, in `gapSessions` order.
 */
export function ingest(state: ConsoleState, ops: readonly unknown[]): { state: ConsoleState; gaps: string[] } {
  const before = new Set(gapSessions(state.view));
  const view = applyOps(state.view, ops);
  if (view === state.view) return { state, gaps: [] };
  return { state: { ...state, view }, gaps: gapSessions(view).filter((sid) => !before.has(sid)) };
}

/** The state with `streams[sid] = status`; the SAME object when it already
 * was. */
export function withStream(state: ConsoleState, sid: string, status: StreamStatus): ConsoleState {
  if (Object.hasOwn(state.streams, sid) && state.streams[sid] === status) return state;
  return { ...state, streams: { ...state.streams, [sid]: status } };
}

/**
 * A ConsoleStore over `transport`, starting from `initial` (default
 * `initialConsole()`).
 *
 * open(sid), when sid is not followed yet:
 *   - The session is known, not stale, and its `lastSeq` > 0: subscribe
 *     with `afterSeq = lastSeq` (resume).
 *   - Otherwise: the view becomes `expectSnapshot(view, sid)` (listeners
 *     run when that changed the state), then subscribe with `afterSeq` 0.
 *   Followed already: nothing.
 * Handlers of a subscription:
 *   - ops: `ingest`; when the state changed, listeners run once. Then for
 *     each sid in `gaps`: `transport.send({ kind: "session.resync", sid })`,
 *     at most once per gap: not again for that sid until it has had no gap
 *     at some later ingest.
 *   - status: `withStream`; listeners run when the state changed.
 *   - reset (the stream starts over: the server's `event: reset`, or a
 *     resync reconnect): the view becomes `expectSnapshot(view, sid)`, so
 *     the snapshot that follows applies whatever its seq (a restarted
 *     emitter's seq starts over); listeners run when that changed the state.
 * close(sid): cancels its subscription and sets its stream to `closed`
 *   (listeners run when that changed the state). Not followed: nothing.
 * send(command): `transport.send(command)`.
 * dispose(): cancels every subscription; later ops, statuses, `open` and
 *   `close` change nothing and run no listener. It does not call
 *   `transport.close()` (a transport may serve more than one store).
 * subscribe(listener): listeners run in the order they subscribed.
 */
export function createConsoleStore(transport: Transport, initial?: ConsoleState): ConsoleStore {
  let state = initial ?? initialConsole();
  let disposed = false;
  const listeners: (() => void)[] = [];
  const streams = new Map<string, () => void>();

  function emit(): void {
    for (const listener of [...listeners]) listener();
  }

  function setState(next: ConsoleState): void {
    if (next === state) return;
    state = next;
    emit();
  }

  function onOps(ops: unknown[]): void {
    if (disposed) return;
    const result = ingest(state, ops);
    setState(result.state);
    for (const sid of result.gaps) {
      void transport.send({ kind: "session.resync", sid });
    }
  }

  function onStatus(sid: string, status: StreamStatus): void {
    if (disposed) return;
    setState(withStream(state, sid, status));
  }

  function onReset(sid: string): void {
    if (disposed) return;
    const view = expectSnapshot(state.view, sid);
    if (view !== state.view) setState({ ...state, view });
  }

  function open(sid: string): void {
    if (disposed || streams.has(sid)) return;
    const known = sessionView(state.view, sid);
    const resume = known !== undefined && !known.stale && known.lastSeq > 0;
    const view = resume ? state.view : expectSnapshot(state.view, sid);
    if (view !== state.view) setState({ ...state, view });
    const afterSeq = resume ? known.lastSeq : 0;
    const handlers = { ops: onOps, status: (status: StreamStatus) => onStatus(sid, status), reset: () => onReset(sid) };
    const cancel = transport.subscribe(sid, handlers, afterSeq);
    streams.set(sid, cancel);
  }

  function close(sid: string): void {
    if (disposed) return;
    const cancel = streams.get(sid);
    if (!cancel) return;
    cancel();
    streams.delete(sid);
    setState(withStream(state, sid, "closed"));
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const cancel of streams.values()) cancel();
    streams.clear();
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
    open,
    close,
    send: (command) => transport.send(command),
    dispose,
  };
}
