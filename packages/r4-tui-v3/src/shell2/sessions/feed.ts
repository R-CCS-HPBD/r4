/**
 * The session list as the shell holds it (task s5-07): fetched with the
 * bridge's `list_sessions`, kept between refreshes, renamed with
 * `session.rename`. Framework-free. Everything from outside comes in
 * through `FeedOptions`: the request port, the reply parser, the clock.
 *
 * No method ever throws or rejects: a failure is `error()`.
 */

import {
  type ListFacts,
  type ListQuery,
  type RemoteStatus,
  type RequestPort,
  type SessionEntry,
  LIST_LIMIT,
  LIST_LIMIT_MAX,
  LIST_TIMEOUT_MS,
  REFRESH_MIN_MS,
} from "./types";

export interface FeedOptions {
  /** One bridge RPC. It may reject, and it may throw at once. */
  request: RequestPort;
  /** The reply of `list_sessions` as entries (`parseSessionList` of
   * ./records; the feed never imports it). It may throw. */
  parse: (reply: unknown, query: ListQuery) => SessionEntry[];
  /** The reply beside its rows (`listFacts` of ./records): how many rows
   * it carries and the server journal's state. Absent: neither is known. */
  facts?: (reply: unknown) => ListFacts;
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

/** The server's own filters as `list_sessions` takes them (audit compute
 * IC-20, 2026-12-24: the feed asked `{ limit }` alone, so `archived` could
 * never match and `state:` / `venue:` saw the newest 50 only). A filter
 * that is not set is left out: an older bridge sees the old request. */
export function listParams(query: ListQuery, limit: number): Record<string, unknown> {
  return {
    limit,
    ...(query.state ? { state: query.state } : {}),
    ...(query.venue ? { venue: query.venue } : {}),
    ...(query.archived ? { include_archived: true } : {}),
    ...(query.children ? { session_kind: "subagent" } : {}),
  };
}

const QUERY_KEYS: ReadonlyArray<keyof ListQuery> = ["state", "venue", "archived", "children"];

export function sameQuery(left: ListQuery, right: ListQuery): boolean {
  return QUERY_KEYS.every((key) => left[key] === right[key]);
}

/**
 * ## `refresh(force = false)`
 *
 * 1. While a refresh is in flight, every call returns that refresh's
 *    promise and sends nothing.
 * 2. Not forced, and the last good refresh ended less than
 *    `REFRESH_MIN_MS` ago (by `now()`): resolves, sends nothing, calls
 *    `onChange` zero times.
 * 3. Else it sends `request("list_sessions", listParams(query, limit),
 *    LIST_TIMEOUT_MS)`: `{ limit: LIST_LIMIT }` until `setQuery` or `more`. `loading()` is true from the call until the
 *    request settles. `onChange` is called once at the start and once when
 *    it settles.
 *    - Good: `entries()` is `parse(reply)`, `error()` is "", `loadedAt()`
 *      is `now()` read when the reply arrived.
 *    - Bad (the request rejects or throws, or `parse` throws): `entries()`
 *      and `loadedAt()` stay as they were; `error()` is
 *      `failureText(err)`.
 *
 * ## `setQuery(query)`, `more()` (IC-20)
 *
 * `setQuery` sets what the next refresh asks for; true when it changed (the
 * limit is `LIST_LIMIT` again and the next refresh is never skipped as
 * fresh). `full()`: the last good reply carried as many rows as were asked
 * for, so there may be more. `more()` asks for `LIST_LIMIT` more rows (at
 * most `LIST_LIMIT_MAX`); it resolves false, and sends nothing, when the
 * list is not full or the limit is reached.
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
  private asked: ListQuery = {};
  private limit = LIST_LIMIT;
  private lastFacts: ListFacts = { count: 0 };
  /** The limit of the last good reply. */
  private answered = LIST_LIMIT;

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

  /** What the list asks the server for. */
  query(): ListQuery {
    return this.asked;
  }

  /** The server journal's state by the last good reply; undefined when
   * the reply did not say (IC-21). */
  remote(): RemoteStatus | undefined {
    return this.lastFacts.remote;
  }

  /** The last good reply was as long as it was allowed to be. */
  full(): boolean {
    return this.loaded !== undefined && this.lastFacts.count >= this.answered;
  }

  setQuery(query: ListQuery): boolean {
    if (sameQuery(query, this.asked)) return false;
    this.asked = query;
    this.limit = LIST_LIMIT;
    this.loaded = undefined;
    return true;
  }

  async more(): Promise<boolean> {
    if (!this.full() || this.limit >= LIST_LIMIT_MAX || this.inFlight) return false;
    this.limit = Math.min(LIST_LIMIT_MAX, this.limit + LIST_LIMIT);
    await this.refresh(true);
    return true;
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
    const query = this.asked;
    try {
      const limit = this.limit;
      const reply = await this.opts.request("list_sessions", listParams(query, limit), LIST_TIMEOUT_MS);
      const entries = this.opts.parse(reply, query);
      // The query changed while this one was out: its rows are not the
      // answer, and the new one is asked before the read is over.
      if (!sameQuery(query, this.asked)) return await this.load();
      this.list = entries;
      this.lastFacts = this.opts.facts?.(reply) ?? { count: entries.length };
      this.answered = limit;
      this.failure = "";
      this.listFailure = "";
      this.loaded = this.now();
    } catch (err) {
      // Nor is its failure the new query's (2026-12-25: the rows of the old
      // filter stayed until the next key).
      if (!sameQuery(query, this.asked)) return await this.load();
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
