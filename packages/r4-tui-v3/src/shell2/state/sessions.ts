/**
 * The Sessions inbox as the shell holds it (lane UX-S5): the list, the
 * page state, the keys while the page is open, and what each key's effect
 * does. Framework-free: the app hands in the runtime's reads, a toast and
 * `onChange`; the pure parts are in `../sessions/`.
 *
 * One bridge, one runtime: "switch" is `load_session` on that bridge (its
 * reply projects to `session.snapshot` and the runtime follows the new
 * session id). A session left this way stays in the inbox for the rest of
 * the run even when the server does not list it (yet).
 *
 * Decisions of this lane (UX-S5 integration, 2026-11-27):
 * - A switch is refused while a turn runs or a message is queued: the queue
 *   belongs to the session it was typed in.
 * - `^N new` starts a new session with `initialize` (its reply is a
 *   snapshot the core projects; 2026-12-04, gap C4). `^E project` answers
 *   with a toast: the project picker is lane UX-S6a's. The footer does not
 *   name `^E` until it works (lane ux, 2026-12-04).
 * - `.` opens the verb menu of the selected row: pin/unpin, archive,
 *   export, stop or pause a remote session (gap C9). The filter takes
 *   `state:`, `venue:` and `archived` (`../sessions/inbox.ts`).
 * - The list is fetched when the bridge is up, on Ctrl+K and on F5; not
 *   after every turn (the idle screen, which shows it, has no turn).
 * - The page is a pane (`../pane.ts`, lane ux 2026-12-04): the same header,
 *   prompt row and footer as every page, and the list's read says
 *   `loading`, `failed` (with `f5 retry`) or `stale` with the core's state
 *   row.
 */

import type { PaneState, PaneStateKind } from "../../../../r4-console-core/src/render/index";
import { type Attention, attention, sessionAttention } from "../../../../r4-console-core/src/tasks/index";
import { type SessionView, type ViewState, sessionViews } from "../../../../r4-console-core/src/view/index";
import { KEY, helpKey } from "../keys-vocab";
import { type Pane, paneChrome, paneRoom, paneScreen } from "../pane";
import type { RecentSession } from "../sessions/render-kit";
import {
  type InboxEffect,
  type InboxRow,
  type InboxState,
  type LiveSession,
  type RequestPort,
  type SessionEntry,
  type SessionVerb,
  LIST_TIMEOUT_MS,
  REFRESH_MIN_MS,
  SessionsFeed,
  UNNAMED,
  applyInboxKey,
  closeInbox,
  failureText,
  inboxFooterKeys,
  inboxLines,
  inboxRows,
  initialInbox,
  liveSessions,
  oneLine,
  openInbox,
  parseSessionList,
  recentSessions,
  titleText,
} from "../sessions/index";
import { QUIT_HINT, QUIT_WINDOW_MS } from "../composer/model";
import { activeGlyphOptions } from "../settings/active";
import { BOOT_SID } from "./runtime";
import type { Screen } from "./screen";

/** What the controller reads of the runtime (`SessionRuntime` has it). */
export interface SessionsHost {
  request: RequestPort;
  sessionId(): string;
  view(): SessionView;
  /** The same reducer frame as the Thread and Tasks, including sessions
   * retained after a switch. Single-view hosts may omit it; their summaries
   * then read `view()` alone. */
  viewState?(): ViewState;
  busy(): boolean;
  queued(): readonly string[];
  /** Footer exceptions (`offline: no bridge`); absent: none. */
  exceptions?(): readonly string[];
}

export interface SessionsOptions {
  host: SessionsHost;
  now: () => number;
  onChange: () => void;
  toast: (text: string) => void;
  /** Ctrl+C twice on the page (the composer, unfocused, cannot see it). */
  quit?: () => void;
  /** Minutes east of UTC for the date of an old session (`localOffsetMin`).
   * Absent: UTC. */
  tzOffsetMin?: () => number;
  /** Where `x export` writes its markdown; absent: the working directory. */
  writeFile?: (file: string, text: string) => Promise<void> | void;
}

export const SWITCH_REFUSED = "a turn is running or a message is queued: stop it (Esc Esc) or wait, then switch";
export const SWITCHING = "the session is still opening: wait for it, then try again";
export const NEW_STARTED = "new session started";
export const PROJECT_NOT_YET = "the project picker is not in this preview yet (lane UX-S6a)";
export const SESSIONS_CRUMB = "Sessions";
const VERB_TIMEOUT_MS = 30_000;
/** venue/stop waits for the worker to drain (classic `stopRemoteSession`). */
const STOP_TIMEOUT_MS = 150_000;

type EffectRunner = (effect: InboxEffect) => void;

interface VerbCall {
  method: string;
  params: Record<string, unknown>;
  /** The past tense the toast says: `pinned`, `archived`. */
  what: string;
  timeoutMs?: number;
}

/** The RPC of one `.` verb on the session `id`; `p` pins or unpins. */
function verbCall(verb: SessionVerb, id: string, entry: SessionEntry | undefined): VerbCall {
  const params = { session_id: id };
  if (verb === "pin") return entry?.pinned ? { method: "session.unpin", params, what: "unpinned" } : { method: "session.pin", params, what: "pinned" };
  const calls: Readonly<Record<Exclude<SessionVerb, "pin">, VerbCall>> = {
    archive: { method: "session.archive", params, what: "archived" },
    export: { method: "export_session", params, what: "exported" },
    stop: { method: "session.venue_stop", params, what: "remote session stopped", timeoutMs: STOP_TIMEOUT_MS },
    pause: { method: "session.venue_pause", params, what: "remote session paused" },
  };
  return calls[verb];
}

async function defaultWrite(file: string, text: string): Promise<void> {
  const { writeFile } = await import("node:fs/promises");
  await writeFile(file, text);
}

export class SessionsController {
  readonly feed: SessionsFeed;
  private state: InboxState = initialInbox();
  /** Sessions this run showed and left, by id: kept in the inbox. */
  private readonly left = new Map<string, SessionEntry>();
  /** Names given here to an open session, until its view names it
   * otherwise: the bridge's rename reply carries no session read-model. */
  private readonly renamed = new Map<string, { name: string; was: string }>();
  /** When Ctrl+C armed the quit on this page; null when it is not armed. */
  private ctrlCAt: number | null = null;
  /** A `load_session` is on its way. */
  private loading = false;
  private readonly opts: SessionsOptions;
  private readonly runners: Readonly<Record<InboxEffect["kind"], EffectRunner>>;

  constructor(opts: SessionsOptions) {
    this.opts = opts;
    this.feed = new SessionsFeed({ request: opts.host.request, parse: parseSessionList, now: opts.now, onChange: opts.onChange });
    this.runners = {
      close: () => undefined,
      open: (effect) => this.switchTo((effect as { id: string }).id),
      new: () => void this.startNew(),
      project: () => opts.toast(PROJECT_NOT_YET),
      rename: (effect) => this.rename(effect as { id: string; name: string }),
      refresh: () => void this.refresh(true),
      verb: (effect) => void this.runVerb(effect as { verb: SessionVerb; id: string }),
    };
  }

  /**
   * A new session (gap C4, 2026-12-04): `initialize` with no session id
   * makes one on this bridge (as the classic `newSession` with a venue
   * does); its reply is the new session's snapshot, which the runtime
   * follows. The session left stays in the inbox and in Recent. Refused
   * while a turn runs, a message waits or a switch is on its way; a
   * refusal or a failure is a toast and leaves the inbox as it was. The
   * inbox closes once the new session is on screen.
   */
  async startNew(): Promise<void> {
    const refusal = this.busyReason();
    if (refusal !== "") return this.opts.toast(refusal);
    this.remember();
    this.loading = true;
    this.opts.onChange();
    try {
      await this.opts.host.request("initialize", {}, LIST_TIMEOUT_MS);
      this.state = closeInbox(this.state);
      this.switched("");
      this.opts.toast(NEW_STARTED);
    } catch (err) {
      this.switched(`could not start a new session: ${failureText(err)}`);
    }
  }

  /** `/resume <id>` and `/sessions resume <id>` (gap S13): select the row,
   * then the switch Enter makes. Resolves when the switch answered. */
  async resume(id: string): Promise<void> {
    const target = id.trim();
    if (target === "") return;
    this.state = { ...this.state, selectedId: target };
    if (target === this.currentId()) return this.opts.toast("that session is already on screen");
    await this.switchTo(target);
  }

  isOpen(): boolean {
    return this.state.open;
  }

  /** A switch was sent and has not answered. */
  switching(): boolean {
    return this.loading;
  }

  inbox(): InboxState {
    return this.state;
  }

  /** Fetch the list; a failure is a toast only when the user asked. */
  async refresh(force = false, quiet = false): Promise<void> {
    // A refresh the feed skips failed nothing: its error() is older (a rename).
    const sends = force || this.feed.loading() || !this.fresh();
    await this.feed.refresh(force);
    const error = this.feed.error();
    if (sends && !quiet && error !== "") this.opts.toast(`sessions: ${error}`);
  }

  /** The last good list is younger than REFRESH_MIN_MS (the feed's rule). */
  private fresh(): boolean {
    const at = this.feed.loadedAt();
    return at !== undefined && this.opts.now() - at < REFRESH_MIN_MS;
  }

  /** Ctrl+K on the Thread: the page opens and the list is fetched. */
  open(): void {
    this.state = openInbox(this.state);
    this.opts.onChange();
    void this.refresh();
  }

  /** One key while the page is open; false when the page is closed. */
  key(chord: string): boolean {
    if (!this.state.open) return false;
    if (chord === "ctrl+c") return this.ctrlC();
    this.ctrlCAt = null;
    const result = applyInboxKey(this.state, chord, this.rows());
    const changed = result.state !== this.state;
    this.state = result.state;
    if (result.effect) this.runners[result.effect.kind](result.effect);
    if (changed || result.effect) this.opts.onChange();
    return true;
  }

  /** Ctrl+C as the composer has it: clear the text being edited; on no
   * text, a hint, and a second press within QUIT_WINDOW_MS quits. */
  private ctrlC(): boolean {
    const at = this.ctrlCAt;
    this.ctrlCAt = null;
    if (this.clearText()) this.opts.onChange();
    else if (at !== null && this.opts.now() - at <= QUIT_WINDOW_MS) this.opts.quit?.();
    else {
      this.ctrlCAt = this.opts.now();
      this.opts.toast(QUIT_HINT);
    }
    return true;
  }

  /** The rename is dropped, else the filter emptied; false when neither had text. */
  private clearText(): boolean {
    const state = this.state;
    if (state.rename !== null) this.state = { ...state, rename: null };
    else if (state.filter !== "") this.state = { ...state, filter: "" };
    return this.state !== state;
  }

  /** Every retained session of this console's runtime, the current one first. */
  live(): LiveSession[] {
    const host = this.opts.host;
    const all = host.viewState === undefined ? [host.view()] : sessionViews(host.viewState());
    const current = host.sessionId();
    const views = [...all.filter((view) => view.session.id === current), ...all.filter((view) => view.session.id !== current)];
    return liveSessions(views, new Set([BOOT_SID])).map((one) => this.withName(one));
  }

  /** The header and terminal title read the same core selector as Tasks. */
  private counts(): Attention {
    const host = this.opts.host;
    return host.viewState === undefined ? sessionAttention(host.view()) : attention(host.viewState());
  }

  /** An open session renamed here shows the new name until its view changes its title. */
  private withName(one: LiveSession): LiveSession {
    const given = this.renamed.get(one.id);
    return given !== undefined && given.was === one.title ? { ...one, title: given.name } : one;
  }

  /** The listed sessions, then the ones this run left and the server does not list. */
  entries(): SessionEntry[] {
    const listed = this.feed.entries();
    const ids = new Set(listed.map((entry) => entry.id));
    return [...listed, ...[...this.left.values()].filter((entry) => !ids.has(entry.id))];
  }

  rows(): InboxRow[] {
    return inboxRows({ entries: this.entries(), live: this.live(), currentId: this.currentId(), filter: this.state.filter });
  }

  /** "Recent in <project>" of the idle screen. */
  recent(): RecentSession[] {
    return recentSessions(this.entries(), { currentId: this.currentId(), project: this.opts.host.view().session.project });
  }

  /** The terminal title over every open session. */
  title(): string {
    return titleText(this.counts());
  }

  /** What the list's read is doing, when it is not simply done. With rows
   * on screen a failure is `stale`, not `failed`. */
  private status(hasRows: boolean): PaneState | undefined {
    if (this.feed.loading() && !hasRows) return { kind: "loading" };
    const error = this.feed.listError();
    if (error === "") return undefined;
    return { kind: hasRows ? "stale" : "error", text: error, retry: KEY.retry };
  }

  /** The header's word: `loading` while the list or a switch is on its way. */
  private chip(status: PaneState | undefined): PaneStateKind | undefined {
    return this.feed.loading() || this.loading ? "loading" : status?.kind;
  }

  /** The inbox as a pane (`../pane.ts`): its rows, its filter (or rename)
   * row for the composer's place, its keys. No help key: on this page `?`
   * is typed text and F1 is not wired (`../keys-vocab.ts`, rule 5). */
  private pane(width: number, room: number, now: number): Pane {
    const rows = this.rows();
    const status = this.status(this.entries().length > 0 || this.live().length > 0);
    const tzOffsetMin = this.opts.tzOffsetMin?.() ?? 0;
    const lines = inboxLines({ rows, state: this.state, width, height: room + 1, now, glyphs: activeGlyphOptions(), tzOffsetMin, status });
    return {
      crumbs: [SESSIONS_CRUMB],
      state: this.chip(status),
      body: lines.slice(0, -1),
      prompt: lines.at(-1)?.spans ?? [],
      keys: inboxFooterKeys(this.state, { rows: rows.length, failed: this.feed.listError() !== "" }),
      help: helpKey("none"),
    };
  }

  /** The frame with the inbox in place of the Thread, the live line and
   * the dock: `project › Sessions` and the state of the list in the
   * header, the filter row in the composer's place, the keys (or the
   * toast) in the footer. On a pane the keys matter more than the model:
   * `paneFooterRow` lets the model yield first. */
  page(screen: Screen, width: number, now: number, toast: string): Screen {
    const host = this.opts.host;
    const chrome = paneChrome(host.view(), { attention: this.counts(), exceptions: host.exceptions?.(), toast, glyphs: activeGlyphOptions() });
    return paneScreen(screen, this.pane(width, paneRoom(screen), now), chrome, width);
  }

  private currentId(): string {
    const id = this.opts.host.sessionId();
    return id === BOOT_SID ? "" : id;
  }

  /** Why a switch or a new session cannot start now; "" when it can. */
  private busyReason(): string {
    const host = this.opts.host;
    if (this.loading) return SWITCHING;
    return host.busy() || host.queued().length > 0 ? SWITCH_REFUSED : "";
  }

  private async switchTo(id: string): Promise<void> {
    const refusal = this.busyReason();
    if (refusal !== "") return this.opts.toast(refusal);
    this.remember();
    this.loading = true;
    try {
      await this.opts.host.request("load_session", { session_id: id }, LIST_TIMEOUT_MS);
      this.switched("");
    } catch (err) {
      this.switched(`could not open the session: ${failureText(err)}`);
    }
  }

  /** One verb of the `.` menu (gap C9), over the bridge's own session RPCs
   * (`src/bridge/session-bridge.ts`, `venue-bridge.ts`). */
  private async runVerb(effect: { verb: SessionVerb; id: string }): Promise<void> {
    const entry = this.entries().find((one) => one.id === effect.id);
    const call = verbCall(effect.verb, effect.id, entry);
    try {
      const result = await this.opts.host.request(call.method, call.params, call.timeoutMs ?? VERB_TIMEOUT_MS);
      this.opts.toast(await this.verbDone(effect, call, result));
      void this.refresh(true, true);
    } catch (err) {
      this.opts.toast(`${call.what} failed: ${failureText(err)}`);
    }
  }

  /** The toast of a verb that worked; an export is written to a file first. */
  private async verbDone(effect: { verb: SessionVerb; id: string }, call: VerbCall, result: unknown): Promise<string> {
    if (effect.verb !== "export") return `${call.what} ${effect.id.slice(0, 8)}`;
    const file = `r4-session-${effect.id.slice(0, 8)}.md`;
    const markdown = typeof (result as { markdown?: unknown })?.markdown === "string" ? (result as { markdown: string }).markdown : "";
    await (this.opts.writeFile ?? defaultWrite)(file, markdown);
    return `exported → ${file}`;
  }

  /** The switch answered: "" when it worked, else the toast. */
  private switched(failure: string): void {
    this.loading = false;
    if (failure !== "") this.opts.toast(failure);
    else void this.refresh(true, true);
    this.opts.onChange();
  }

  /** The session on screen, kept in the inbox once it is left. */
  private remember(): void {
    const id = this.currentId();
    if (id === "") return;
    const session = this.opts.host.view().session;
    const listed = this.feed.entries().find((entry) => entry.id === id);
    const entry: SessionEntry = listed ?? {
      id,
      title: oneLine(this.renamed.get(id)?.name ?? session.title) || UNNAMED,
      project: session.project,
      model: session.model,
      venue: session.venue,
      state: "",
      updatedAt: undefined,
      turns: 0,
      pinned: false,
      archived: false,
    };
    this.left.set(id, { ...entry, updatedAt: this.opts.now() });
  }

  private rename(effect: { id: string; name: string }): void {
    void this.feed.rename(effect.id, effect.name).then((ok) => {
      if (ok) this.renamedHere(effect.id, effect.name);
      this.opts.toast(ok ? `renamed to ${effect.name}` : `rename failed: ${this.feed.error()}`);
    });
  }

  private renamedHere(id: string, name: string): void {
    const kept = this.left.get(id);
    if (kept) this.left.set(id, { ...kept, title: name });
    const open = this.opts.host.view().session;
    if (open.id === id) this.renamed.set(id, { name, was: open.title });
  }

  /** The page closes without an effect (the shell quits, the bridge died). */
  close(): void {
    this.state = closeInbox(this.state);
  }
}
