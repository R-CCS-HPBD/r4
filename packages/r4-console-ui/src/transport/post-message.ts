/**
 * The webview Transport (VS Code, lane UX-W5): ops and command results come
 * from the host as messages; subscriptions and commands go to it as
 * messages. The message shapes are `HostMessage` and `WebviewMessage` in
 * `../types.ts`. Task w1-02.
 *
 * createPostMessageTransport(channel, options):
 *   Calls `channel.listen(handler)` exactly once, at creation.
 *
 * subscribe(sid, handlers, afterSeq):
 *   1. A subscription to the same sid is replaced: the old handlers get
 *      nothing more (no unsubscribe message is posted for it).
 *   2. `handlers.status("connecting")`, then posts
 *      `{ type: "r4.view.subscribe", sid, afterSeq }` (`afterSeq` 0 when
 *      absent).
 *   3. The returned Unsubscribe, when this subscription is still the
 *      current one for sid: drops it and posts
 *      `{ type: "r4.view.unsubscribe", sid }`. Otherwise (replaced, called
 *      twice, transport closed) it does nothing.
 *
 * Inbound (`data` given to the listen handler):
 *   - `{ type: "r4.view.ops", sid, ops }` with `ops` a non-empty array and a
 *     current subscription for sid: `handlers.ops(ops)`.
 *   - `{ type: "r4.view.status", sid, status }` with `status` one of
 *     `connecting`, `open`, `retrying`, `closed` and a current subscription
 *     for sid: `handlers.status(status)`.
 *   - `{ type: "r4.command.result", id, result }` for a pending id: that
 *     command's promise resolves with `result` when `result` is an object
 *     whose `ok` is a boolean, else with
 *     `{ ok: false, error: "malformed result" }`. The id is no longer pending.
 *   - Anything else (other types, missing fields, non-objects, unknown ids):
 *     ignored, never throws.
 *
 * send(command):
 *   After `close()`: resolves `{ ok: false, error: CLOSED }`, posts nothing.
 *   Otherwise the id is `c<n>`, n counting from 1 per transport; posts
 *   `{ type: "r4.command", id, command }`. No result within
 *   `options.timeoutMs` (default DEFAULT_TIMEOUT_MS) milliseconds: resolves
 *   `{ ok: false, error: TIMEOUT }` and a later result for that id is
 *   ignored. A throwing `channel.post`: resolves `{ ok: false, error }` with
 *   the Error's message. Never rejects.
 *
 * close(): calls the function `listen` returned, resolves every pending
 * command with `{ ok: false, error: CLOSED }`, clears their timers, drops
 * every subscription. Posts nothing. A second call does nothing.
 */

import {
  CLOSED,
  type Command,
  type CommandResult,
  DEFAULT_TIMEOUT_MS,
  type MessageChannelLike,
  type PostMessageOptions,
  type StreamHandlers,
  type StreamStatus,
  TIMEOUT,
  type Transport,
  type Unsubscribe,
  type WebviewMessage,
} from "../types";

interface Subscription {
  handlers: StreamHandlers;
}

interface PendingCommand {
  resolve(result: CommandResult): void;
  timer: ReturnType<typeof setTimeout>;
}

const STREAM_STATUSES: ReadonlySet<string> = new Set(["connecting", "open", "retrying", "closed"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStreamStatus(value: unknown): value is StreamStatus {
  return typeof value === "string" && STREAM_STATUSES.has(value);
}

function isCommandResult(value: unknown): value is CommandResult {
  return isRecord(value) && typeof value.ok === "boolean";
}

function failure(error: string): CommandResult {
  return { ok: false, error };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function noop(): void {}

export function createPostMessageTransport(channel: MessageChannelLike, options: PostMessageOptions = {}): Transport {
  const subscriptions = new Map<string, Subscription>();
  const pending = new Map<string, PendingCommand>();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let closed = false;
  let nextCommandId = 1;

  function settleCommand(id: string, result: CommandResult): void {
    const command = pending.get(id);
    if (!command) return;
    pending.delete(id);
    clearTimeout(command.timer);
    command.resolve(result);
  }

  function receiveOps(message: Record<string, unknown>): void {
    if (typeof message.sid !== "string" || !Array.isArray(message.ops) || message.ops.length === 0) return;
    subscriptions.get(message.sid)?.handlers.ops(message.ops);
  }

  function receiveStatus(message: Record<string, unknown>): void {
    if (typeof message.sid !== "string" || !isStreamStatus(message.status)) return;
    subscriptions.get(message.sid)?.handlers.status(message.status);
  }

  function receiveResult(message: Record<string, unknown>): void {
    if (typeof message.id !== "string") return;
    const result = isCommandResult(message.result) ? message.result : failure("malformed result");
    settleCommand(message.id, result);
  }

  function receive(data: unknown): void {
    if (!isRecord(data)) return;
    switch (data.type) {
      case "r4.view.ops":
        receiveOps(data);
        break;
      case "r4.view.status":
        receiveStatus(data);
        break;
      case "r4.command.result":
        receiveResult(data);
        break;
    }
  }

  function subscribe(sid: string, handlers: StreamHandlers, afterSeq = 0): Unsubscribe {
    if (closed) return noop;
    const subscription: Subscription = { handlers };
    subscriptions.set(sid, subscription);
    handlers.status("connecting");
    const message: WebviewMessage = { type: "r4.view.subscribe", sid, afterSeq };
    channel.post(message);
    return () => {
      if (closed || subscriptions.get(sid) !== subscription) return;
      subscriptions.delete(sid);
      const unsubscribe: WebviewMessage = { type: "r4.view.unsubscribe", sid };
      channel.post(unsubscribe);
    };
  }

  function send(command: Command): Promise<CommandResult> {
    if (closed) return Promise.resolve(failure(CLOSED));
    const id = `c${nextCommandId++}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => settleCommand(id, failure(TIMEOUT)), timeoutMs);
      pending.set(id, { resolve, timer });
      try {
        const message: WebviewMessage = { type: "r4.command", id, command };
        channel.post(message);
      } catch (error) {
        settleCommand(id, failure(errorMessage(error)));
      }
    });
  }

  function close(): void {
    if (closed) return;
    closed = true;
    unlisten();
    subscriptions.clear();
    for (const id of [...pending.keys()]) settleCommand(id, failure(CLOSED));
  }

  const unlisten = channel.listen(receive);
  return { subscribe, send, close };
}
