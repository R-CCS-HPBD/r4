/**
 * The browser Transport: one EventSource per followed session for ops, one
 * fetch POST per command (plan UI-D5). The same shapes serve the gateway
 * and `r4 web` (contracts/web/v1/routes.json). EventSource and fetch are
 * injected, so the module runs under test without a network. Task w1-01;
 * the `reset`/`end` events and the resync reconnect came with the web join.
 *
 * subscribe(sid, handlers, afterSeq):
 *   1. A subscription to the same sid is cancelled first (its source is
 *      closed; its handlers get nothing more).
 *   2. `handlers.status("connecting")`, then
 *      `options.eventSource(eventsUrl(options.base, sid, afterSeq))`.
 *   3. `onopen` → `status("open")`.
 *      `onmessage` → `parseEventData(event.data)`; when not empty,
 *      `handlers.ops(list)`.
 *      `onerror` → `status("closed")` when the source's `readyState` is 2,
 *      else `status("retrying")` (the browser reconnects by itself).
 *      Named `reset` → `handlers.reset?.()` (a snapshot follows that must
 *      apply whatever its seq). Named `end` → the subscription is cancelled
 *      and `status("closed")` (the session is gone).
 *   4. The returned Unsubscribe closes the source and silences the handlers
 *      (no status is sent for it). A second call does nothing.
 *   After `close()`, `subscribe` creates no source, calls no handler and
 *   returns a function that does nothing.
 *
 * send(command):
 *   After `close()`: resolves `{ ok: false, error: CLOSED }` without a fetch.
 *   `session.resync`: no fetch. With a live subscription to that sid:
 *   `handlers.reset?.()`, then the stream is reopened with the same
 *   handlers and no resume id (the server starts it with a snapshot);
 *   `{ ok: true }`. Without one: `{ ok: false, error: NOT_SUBSCRIBED }`.
 *   A command with no HTTP route (`commandRequest` undefined):
 *   `{ ok: false, error: NO_ROUTE }`, no fetch.
 *   Otherwise `commandRequest(base, command)` is fetched with
 *   `{ method: "POST", headers: { "content-type": "application/json",
 *   ...options.headers }, body: JSON.stringify(request.body),
 *   credentials: "same-origin" }` and the result is
 *   `resultOf(response.ok, response.status, await response.text())`.
 *   A thrown or rejected fetch or text(): `{ ok: false, error }` with the
 *   Error's message (or `String(thrown)`), no `status`. Never rejects.
 *
 * close(): cancels every subscription (each source closed once).
 */

import type {
  Command,
  CommandResult,
  EventSourceLike,
  HttpRequest,
  SseOptions,
  StreamHandlers,
  Transport,
  Unsubscribe,
} from "../types";
import { CLOSED } from "../types";
import { commandRequest, eventsUrl, parseEventData, resultOf } from "./routes";

/** `error` of a command no HTTP route serves (contracts/web/v1 `unserved`). */
export const NO_ROUTE = "not served over HTTP";
/** `error` of a resync for a session with no open stream. */
export const NOT_SUBSCRIBED = "no open stream for this session";

interface Subscription {
  handlers: StreamHandlers;
  /** Closes the current source (a resync swaps it). */
  cancelSource: Unsubscribe;
  /** What `subscribe` returned: closes the current source, forgets the sid. */
  stop: Unsubscribe;
}

/** Close `source` and silence its handlers; a second call does nothing. */
function silencer(source: EventSourceLike): { cancel: Unsubscribe; live: () => boolean } {
  let live = true;
  return {
    live: () => live,
    cancel: () => {
      if (!live) return;
      live = false;
      source.onopen = null;
      source.onmessage = null;
      source.onerror = null;
      source.close();
    },
  };
}

/** Wire the source's events to `handlers` while `live()`. */
function listen(source: EventSourceLike, handlers: StreamHandlers, live: () => boolean, stop: Unsubscribe): void {
  source.onopen = () => {
    if (live()) handlers.status("open");
  };
  source.onmessage = (event) => {
    if (!live()) return;
    const ops = parseEventData(event.data);
    if (ops.length > 0) handlers.ops(ops);
  };
  source.onerror = () => {
    if (live()) handlers.status(source.readyState === 2 ? "closed" : "retrying");
  };
  source.addEventListener?.("reset", () => {
    if (live()) handlers.reset?.();
  });
  source.addEventListener?.("end", () => {
    if (!live()) return;
    stop();
    handlers.status("closed");
  });
}

async function post(options: SseOptions, request: HttpRequest): Promise<CommandResult> {
  try {
    const response = await options.fetch(request.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...options.headers },
      body: JSON.stringify(request.body),
      credentials: "same-origin",
    });
    return resultOf(response.ok, response.status, await response.text());
  } catch (thrown) {
    return { ok: false, error: thrown instanceof Error ? thrown.message : String(thrown) };
  }
}

export function createSseTransport(options: SseOptions): Transport {
  const subscriptions = new Map<string, Subscription>();
  let closed = false;

  /** Open a source for `sub` (its earlier source, if any, is already closed). */
  function connect(sid: string, sub: Subscription, afterSeq?: number): void {
    sub.handlers.status("connecting");
    const source = options.eventSource(eventsUrl(options.base, sid, afterSeq));
    const { cancel, live } = silencer(source);
    sub.cancelSource = cancel;
    listen(source, sub.handlers, live, sub.stop);
  }

  function subscribe(sid: string, handlers: StreamHandlers, afterSeq?: number): Unsubscribe {
    if (closed) return () => {};
    subscriptions.get(sid)?.stop();
    const sub: Subscription = { handlers, cancelSource: () => {}, stop: () => {} };
    // One stop per subscribe call: it also ends a source a resync reopened.
    sub.stop = () => {
      sub.cancelSource();
      if (subscriptions.get(sid) === sub) subscriptions.delete(sid);
    };
    subscriptions.set(sid, sub);
    connect(sid, sub, afterSeq);
    return sub.stop;
  }

  function resync(sid: string): CommandResult {
    const sub = subscriptions.get(sid);
    if (sub === undefined) return { ok: false, error: NOT_SUBSCRIBED };
    sub.cancelSource();
    sub.handlers.reset?.();
    connect(sid, sub);
    return { ok: true };
  }

  async function send(command: Command): Promise<CommandResult> {
    if (closed) return { ok: false, error: CLOSED };
    if (command.kind === "session.resync") return resync(command.sid);
    const request = commandRequest(options.base, command);
    if (request === undefined) return { ok: false, error: NO_ROUTE };
    return post(options, request);
  }

  function close(): void {
    if (closed) return;
    closed = true;
    for (const { stop } of [...subscriptions.values()]) stop();
    subscriptions.clear();
  }

  return { subscribe, send, close };
}
