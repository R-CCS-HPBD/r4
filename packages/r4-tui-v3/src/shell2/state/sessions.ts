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
 * - `^N new` and `^E project` answer with a toast: a new session needs a
 *   reply the core projects (only `initialize` and `load_session` are), and
 *   the project picker is lane UX-S6a's.
 * - The list is fetched when the bridge is up, on Ctrl+K and on F5; not
 *   after every turn (the idle screen, which shows it, has no turn).
 */

import type { Row } from "../../../../r4-console-core/src/render/index";
import { type Attention, attention, sessionAttention } from "../../../../r4-console-core/src/tasks/index";
import { type SessionView, type ViewState, sessionViews } from "../../../../r4-console-core/src/view/index";
import { type RecentSession, MARK, SEP, justify, span, truncateSpans } from "../sessions/render-kit";
import {
  type InboxEffect,
  type InboxRow,
  type InboxState,
  type LiveSession,
  type RequestPort,
  type SessionEntry,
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
}

export interface SessionsOptions {
  host: SessionsHost;
  now: () => number;
  onChange: () => void;
  toast: (text: string) => void;
  /** Ctrl+C twice on the page (the composer, unfocused, cannot see it). */
  quit?: () => void;
}

export const SWITCH_REFUSED = "a turn is running or a message is queued: stop it (Esc Esc) or wait, then switch";
export const SWITCHING = "the session is still opening: wait for it, then try again";
export const NEW_NOT_YET = "a new session is not in this preview yet (^N: lane UX-S5 follow-up)";
export const PROJECT_NOT_YET = "the project picker is not in this preview yet (lane UX-S6a)";
export const SESSIONS_CRUMB = "Sessions";

type EffectRunner = (effect: InboxEffect) => void;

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
      new: () => opts.toast(NEW_NOT_YET),
      project: () => opts.toast(PROJECT_NOT_YET),
      rename: (effect) => this.rename(effect as { id: string; name: string }),
      refresh: () => void this.refresh(true),
    };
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

  /** The frame with the page in place of the Thread, the live line and
   * the dock, `› Sessions` in the header and the page's keys (or the
   * toast) as the footer: the core's footer drops keys that do not fit
   * beside the model, and on this page the keys matter more. */
  page(screen: Screen, width: number, now: number, toast: string): Screen {
    const height = screen.thread.length + screen.live.length + screen.dock.length;
    const thread = inboxLines({ rows: this.rows(), state: this.state, width, height, now, glyphs: activeGlyphOptions() });
    const text = toast !== "" ? toast : inboxFooterKeys(this.state).join(SEP);
    const footer: Row = { region: "footer", spans: truncateSpans([span(` ${text}`, toast !== "" ? undefined : "dim")], width) };
    return { ...screen, header: [this.header(width)], thread, live: [], dock: [], footer: [footer] };
  }

  private header(width: number): Row {
    const session = this.opts.host.view().session;
    const left = [session.project, `${MARK.crumb} ${SESSIONS_CRUMB}`].filter((part) => part !== "").join(" ");
    const count = this.counts().needsYou;
    const right = count > 0 ? [span(`${count} ${count === 1 ? "needs" : "need"} you`, "needsYou")] : [];
    return { region: "header", spans: justify([span(` ${left}`, "bold")], right, width) };
  }

  private currentId(): string {
    const id = this.opts.host.sessionId();
    return id === BOOT_SID ? "" : id;
  }

  private switchTo(id: string): void {
    const host = this.opts.host;
    if (this.loading) return this.opts.toast(SWITCHING);
    if (host.busy() || host.queued().length > 0) return this.opts.toast(SWITCH_REFUSED);
    this.remember();
    this.loading = true;
    host.request("load_session", { session_id: id }, LIST_TIMEOUT_MS).then(
      () => this.switched(""),
      (err: unknown) => this.switched(`could not open the session: ${failureText(err)}`),
    );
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
