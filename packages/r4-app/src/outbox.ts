/**
 * Every command of the app goes out through here (React glue over
 * lib/outcome.ts; UX review 2026-12-30, web-next-rubric-01, -02, -03, -18):
 * the answer is never thrown away. A failure becomes a notice in the pane
 * it was sent from, a 401 ends the sign-in for the whole app, and a Task
 * stop the server does not serve is not offered again.
 *
 * Nothing is held back here once the sign-in ended: every command still
 * asks the server, so the app works again as soon as the server accepts
 * one (the user signed in again in another tab).
 */

import { useCallback, useEffect, useRef, useState } from "react";

import {
  NO_NOTICES,
  type NoticePlace,
  type Notices,
  markRestored,
  noticesAfter,
  signInEnded,
  taskStopUnsupported,
  without,
} from "./lib/outcome";
import type { Command, CommandResult, ConsoleStore } from "./ui";

export interface Outbox {
  /** Send, and learn from the answer; no notice (the caller shows its own). */
  request: (command: Command) => Promise<CommandResult>;
  /** Learn from the answer to a command the caller sent on the store
   * itself (Archive): the sign-in, and what the server does not serve. */
  learn: (command: Command, result: CommandResult) => void;
  /** Send from a pane; a failure becomes a notice of that pane. The answer
   * is also given back (a control waits on it). */
  sendFrom: (place: NoticePlace, command: Command) => Promise<CommandResult>;
  /** Open the stream of `sid` again. A stream the server ended has no
   * subscription left to resync (console-ui sse.ts drops it on `end`), so
   * it is then closed and opened anew. */
  reload: (sid: string) => void;
  notices: Notices;
  /** Take the notice `id` away. */
  dismiss: (id: number) => void;
  /** The unsent message of the notice `id` is back in the composer. */
  restored: (id: number) => void;
  /** The sign-in ended: the server's last answer was a 401, or the expiry
   * passed and the server has accepted nothing since. */
  signInEnded: boolean;
  /** The server may serve a stop of one Task (no 501 seen for it). */
  taskStop: boolean;
  /** The HTTP status of a refused call made elsewhere (the session list). */
  onStatus: (status: number) => void;
}

/** Is the component still mounted? */
function useActive(): { current: boolean } {
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  return active;
}

/** The sign-in as the server's answers tell it. `expired`: the expiry
 * passed on the app's clock; an answer the server accepted after that
 * means the user signed in again elsewhere (another tab). */
function useSignIn(expired: boolean): { ended: boolean; learn: (command: Command, result: CommandResult) => void; refuse: () => void } {
  const [refused, setRefused] = useState(false);
  const [renewed, setRenewed] = useState(false);
  const late = useRef(expired);
  late.current = expired;
  const refuse = useCallback(() => {
    setRefused(true);
    setRenewed(false);
  }, []);
  const learn = useCallback(
    (command: Command, result: CommandResult) => {
      if (signInEnded(result)) return refuse();
      if (!result.ok || command.kind === "session.resync") return;
      setRefused(false);
      if (late.current) setRenewed(true);
    },
    [refuse],
  );
  return { ended: refused || (expired && !renewed), learn, refuse };
}

/** `expired`: the session's expiry passed on the app's clock. */
export function useOutbox(store: ConsoleStore, expired: boolean): Outbox {
  const [notices, setNotices] = useState<Notices>(NO_NOTICES);
  const [taskStop, setTaskStop] = useState(true);
  const active = useActive();
  const nextId = useRef(0);
  const signIn = useSignIn(expired);
  const { learn: learnSignIn, refuse } = signIn;
  const learn = useCallback(
    (command: Command, result: CommandResult) => {
      if (!active.current) return;
      learnSignIn(command, result);
      if (taskStopUnsupported(command, result)) setTaskStop(false);
    },
    [active, learnSignIn],
  );
  const request = useCallback(
    async (command: Command) => {
      const result = await store.send(command);
      learn(command, result);
      return result;
    },
    [store, learn],
  );
  const sendFrom = useCallback(
    async (place: NoticePlace, command: Command) => {
      const result = await request(command);
      if (!active.current) return result;
      nextId.current += 1;
      const id = nextId.current;
      setNotices((current) => noticesAfter(current, place, command, result, id));
      return result;
    },
    [request, active],
  );
  const reload = useCallback(
    (sid: string) => {
      void request({ kind: "session.resync", sid }).then((result) => {
        if (result.ok || !active.current) return;
        store.close(sid);
        store.open(sid);
      });
    },
    [request, store, active],
  );
  const dismiss = useCallback((id: number) => setNotices((current) => without(current, id)), []);
  const restored = useCallback((id: number) => setNotices((current) => markRestored(current, id)), []);
  const onStatus = useCallback(
    (status: number) => {
      if (status === 401) refuse();
    },
    [refuse],
  );
  return { request, learn, sendFrom, reload, notices, dismiss, restored, signInEnded: signIn.ended, taskStop, onStatus };
}
