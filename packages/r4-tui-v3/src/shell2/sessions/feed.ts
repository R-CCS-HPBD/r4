/**
 * The session list as the shell holds it (task s5-07): fetched with the
 * bridge's `list_sessions`, kept between refreshes, renamed with
 * `session.rename`. Framework-free. Everything from outside comes in
 * through `FeedOptions`: the request port, the reply parser, the clock.
 *
 * No method ever throws or rejects: a failure is `error()`.
 */

import { type RequestPort, type SessionEntry, LIST_LIMIT, LIST_TIMEOUT_MS, REFRESH_MIN_MS } from "./types";

export interface FeedOptions {
  /** One bridge RPC. It may reject, and it may throw at once. */
  request: RequestPort;
  /** The reply of `list_sessions` as entries (`parseSessionList` of
   * ./records; the feed never imports it). It may throw. */
  parse: (reply: unknown) => SessionEntry[];
  /** The clock (epoch ms); default `Date.now`. */
  now?: () => number;
  /** Called after every change of `entries()`, `error()` or `loading()`. */
  onChange?: () => void;
}

/** A failure as one line: the first line of an Error's message (of
 * `String(err)` for anything else), trimmed. */
export function failureText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return (text.split("\n")[0] ?? "").trim();
}

/**
 * ## `refresh(force = false)`
 *
 * 1. While a refresh is in flight, every call returns that refresh's
 *    promise and sends nothing.
 * 2. Not forced, and the last good refresh ended less than
 *    `REFRESH_MIN_MS` ago (by `now()`): resolves, sends nothing, calls
 *    `onChange` zero times.
 * 3. Else it sends `request("list_sessions", { limit: LIST_LIMIT },
 *    LIST_TIMEOUT_MS)`. `loading()` is true from the call until the
 *    request settles. `onChange` is called once at the start and once when
 *    it settles.
 *    - Good: `entries()` is `parse(reply)`, `error()` is "", `loadedAt()`
 *      is `now()` read when the reply arrived.
 *    - Bad (the request rejects or throws, or `parse` throws): `entries()`
 *      and `loadedAt()` stay as they were; `error()` is
 *      `failureText(err)`.
 *
 * ## `rename(id, name)`
 *
 * Sends `request("session.rename", { session_id: id, name },
 * LIST_TIMEOUT_MS)`.
 * - Good: resolves true; `error()` is ""; the entry with that id has the
 *   new `title` (a new array and a new object for that entry; the other
 *   entries are the same objects; an id that is not listed changes no
 *   entry). `onChange` is called once.
 * - Bad: resolves false; the entries are untouched; `error()` is
 *   `failureText(err)`. `onChange` is called once.
 */
export class SessionsFeed {
  private readonly opts: FeedOptions;
  private readonly now: () => number;
  private readonly onChange: () => void;
  private list: readonly SessionEntry[] = [];
  private failure = "";
  private listFailure = "";
  private loaded: number | undefined = undefined;
  private inFlight: Promise<void> | null = null;

  constructor(opts: FeedOptions) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
    const listener = opts.onChange;
    // The listener is the shell's; one that throws must not break the promise of "never throws".
    this.onChange = () => {
      try {
        listener?.();
      } catch {
        // a repaint that failed is the shell's problem, not the feed's
      }
    };
  }

  /** The entries of the last good refresh; [] before the first. */
  entries(): readonly SessionEntry[] {
    return this.list;
  }

  /** Why the last refresh or rename failed; "" when it did not. */
  error(): string {
    return this.failure;
  }

  /** Why the last refresh failed; "" when it worked (a rename that failed
   * is not here: the list on screen is still the list). */
  listError(): string {
    return this.listFailure;
  }

  /** When the last good refresh ended (epoch ms); undefined before it. */
  loadedAt(): number | undefined {
    return this.loaded;
  }

  /** A refresh is in flight. */
  loading(): boolean {
    return this.inFlight !== null;
  }

  refresh(force = false): Promise<void> {
    if (this.inFlight) return this.inFlight;
    if (!force && this.quiet()) return Promise.resolve();
    this.onChange();
    // `settled` runs in a `.then`, never inside `load`: a port that throws
    // at once finishes `load` before `inFlight` is stored here.
    this.inFlight = this.load().then(() => this.settled());
    return this.inFlight;
  }

  async rename(id: string, name: string): Promise<boolean> {
    const ok = await this.sendRename(id, name);
    this.onChange();
    return ok;
  }

  /** True while the last good refresh is still fresh enough to reuse. */
  private quiet(): boolean {
    return this.loaded !== undefined && this.now() - this.loaded < REFRESH_MIN_MS;
  }

  private settled(): void {
    this.inFlight = null;
    this.onChange();
  }

  private async load(): Promise<void> {
    try {
      const reply = await this.opts.request("list_sessions", { limit: LIST_LIMIT }, LIST_TIMEOUT_MS);
      const entries = this.opts.parse(reply);
      this.list = entries;
      this.failure = "";
      this.listFailure = "";
      this.loaded = this.now();
    } catch (err) {
      this.failure = failureText(err);
      this.listFailure = this.failure;
    }
  }

  private async sendRename(id: string, name: string): Promise<boolean> {
    try {
      await this.opts.request("session.rename", { session_id: id, name }, LIST_TIMEOUT_MS);
      this.list = this.list.map((one) => (one.id === id ? { ...one, title: name } : one));
      this.failure = "";
      return true;
    } catch (err) {
      this.failure = failureText(err);
      return false;
    }
  }
}
