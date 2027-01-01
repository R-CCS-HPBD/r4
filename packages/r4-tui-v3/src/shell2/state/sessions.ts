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
 * - 2026-12-24 (parity wave; audit compute IC-19..IC-27, slash A5): the
 *   filter words the server filters by are asked of the server
 *   (`queryOf`), and a move past the last row asks for more; the selected
 *   row has a detail line; a journal that is down is said; `^N` offers the
 *   venue when the server is reachable; `^E` shows the project list; the
 *   `.` menu has `r resume` and `s run on server`, and refuses a verb a row
 *   cannot take with the reason; `children` lists sub-agent sessions; an
 *   export has front-matter; `/tab next|prev|<n>|close|reopen` are moves
 *   between sessions (`tab`).
 * - The page is a pane (`../pane.ts`, lane ux 2026-12-04): the same header,
 *   prompt row and footer as every page, and the list's read says
 *   `loading`, `failed` (with `f5 retry`) or `stale` with the core's state
 *   row.
 */

import type { PaneState, PaneStateKind } from "../../../../r4-console-core/src/render/index";
import { type Attention, attention, sessionAttention } from "../../../../r4-console-core/src/tasks/index";
import { type SessionView, type ViewState, sessionViews } from "../../../../r4-console-core/src/view/index";
import { KEY, helpKey } from "../keys-vocab";
import { THAT_CHANGED, questionOf } from "../menu/confirm";
import { type Pane, paneChrome, paneRoom, paneScreen } from "../pane";
import type { RecentSession } from "../sessions/render-kit";
import {
  INBOX_KEYS,
  type InboxEffect,
  type InboxRow,
  type InboxState,
  LIST_LIMIT_MAX,
  type ListQuery,
  type LiveSession,
  type RemoteStatus,
  type RequestPort,
  type SessionEntry,
  type SessionVerb,
  LIST_TIMEOUT_MS,
  RENAME_LETTER,
  REFRESH_MIN_MS,
  SessionsFeed,
  UNNAMED,
  type VerbFacts,
  applyInboxKey,
  closeInbox,
  entryFacts,
  exportDocument,
  failureText,
  inboxFooterKeys,
  inboxLines,
  inboxRows,
  initialInbox,
  listFacts,
  liveSessions,
  menuItemsOf,
  oneLine,
  openInbox,
  parseSessionList,
  queryOf,
  recentSessions,
  renameRefusal,
  selectedRow,
  titleText,
  verbHints,
  questionHints,
  verbRefusal,
  verbsFor,
} from "../sessions/index";
import { QUIT_HINT, QUIT_WINDOW_MS } from "../composer/model";
import { menuKey } from "../menu/model";
import type { MenuItem } from "../menu/types";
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
  /** `^E` (IC-24): show the project list. Absent: a toast names the command. */
  openProjects?: () => void;
  /** A slash line, run as if it was typed (IC-22: the venue choice of a
   * new session; IC-23: run this session on the server). Absent: a new
   * session starts on this machine and `s` names the command. */
  command?: (line: string) => void;
  /** IC-26: show the Task of a sub-agent of the session on screen. Absent:
   * a toast says where its log is. */
  openTask?: (taskId: string) => void;
}

export const SWITCH_REFUSED = "a turn is running or a message is queued: stop it (Esc Esc) or wait, then switch";
export const SWITCHING = "the session is still opening: wait for it, then try again";
export const NEW_STARTED = "new session started";
/** `^E` with no project list to show (a host without the pages). */
export const PROJECT_NOT_YET = "the project list did not open: type /project";
/** IC-21: the list is this machine's only, and why. */
export const SERVER_UNAVAILABLE = "server sessions unavailable";
/** The commands behind `^N` with a server (IC-22) and `s` (IC-23). */
export const NEW_WITH_VENUE = "/sessions new";
export const RUN_ON_SERVER = "/venue start";
export const NO_MORE = `${LIST_LIMIT_MAX} sessions listed: narrow them with a filter word`;
export const ONLY_SESSION = "no other session to go to: ^N starts one";
export const NONE_LEFT = "no session was left in this run: ^K lists them";
export const CHILD_ELSEWHERE = "opened its session: the sub-agent's log is in Tasks (^T)";
export const CHILD_IN_TASKS = "this sub-agent's log is in Tasks (^T)";
const CHILD_PAGE_LIMIT = 100;
/** The session being renamed is not listed any more. */
export const RENAME_GONE = "not renamed: that session is no longer listed";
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
  const calls: Readonly<Record<Exclude<SessionVerb, "pin" | "serve">, VerbCall>> = {
    archive: { method: "session.archive", params, what: "archived" },
    export: { method: "export_session", params, what: "exported" },
    stop: { method: "session.venue_stop", params, what: "remote session stopped", timeoutMs: STOP_TIMEOUT_MS },
    pause: { method: "session.venue_pause", params, what: "remote session paused" },
    // IC-23 (2026-12-24): the classic `/venue resume <id>`.
    resume: { method: "session.venue_resume", params, what: "remote session resumed" },
  };
  return calls[verb as Exclude<SessionVerb, "pin" | "serve">];
}

/** IC-21: the journal is down, on a console that has a server. `unwired`
 * is a console with no server mirror: nothing is missing there. */
function serverDown(remote: RemoteStatus | undefined): remote is RemoteStatus {
  return remote !== undefined && !remote.available && remote.reason !== "" && remote.mode !== "unwired";
}

/** The keys of the open `.` menu; a row with no verb has only Esc. */
function menuFooter(facts: VerbFacts | undefined): string[] {
  return facts && verbsFor(facts).length > 0 ? [KEY.run, KEY.close] : [KEY.close];
}

/** `/tab <n>`: the n-th row, or why there is none. */
function nthRow(rows: readonly InboxRow[], index: number): InboxRow | string {
  return rows[index - 1] ?? `there ${rows.length === 1 ? "is 1 session" : `are ${rows.length} sessions`}: /tab 1..${Math.max(1, rows.length)}`;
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
  /** The sessions this run left, oldest first (`/tab close`, `/tab reopen`). */
  private leftOrder: string[] = [];
  private readonly opts: SessionsOptions;
  private readonly runners: Readonly<Record<InboxEffect["kind"], EffectRunner>>;

  constructor(opts: SessionsOptions) {
    this.opts = opts;
    this.feed = new SessionsFeed({ request: opts.host.request, parse: parseSessionList, facts: listFacts, now: opts.now, onChange: opts.onChange });
    this.runners = {
      close: () => undefined,
      open: (effect) => void this.openRow((effect as { id: string }).id),
      new: () => void this.startNew(),
      project: () => this.showProjects(),
      rename: (effect) => this.rename(effect as { id: string; name: string }),
      refresh: () => void this.refresh(true),
      more: () => void this.more(),
      verb: (effect) => void this.runVerb(effect as { verb: SessionVerb; id: string; confirmed?: true }),
      gone: (effect) => opts.toast((effect as { what: string }).what === "menu" ? THAT_CHANGED : RENAME_GONE),
    };
  }

  /** `^E` (IC-24): the project list; the inbox is closed by the key. */
  private showProjects(): void {
    if (this.opts.openProjects) this.opts.openProjects();
    else this.opts.toast(PROJECT_NOT_YET);
  }

  /** A move past the last row (IC-20): the next rows of the list. */
  private async more(): Promise<void> {
    if (!(await this.feed.more()) && this.feed.full()) this.opts.toast(NO_MORE);
  }

  /** The list asks the server for what the filter on screen names; a
   * closed inbox lists the conversations (the idle screen reads them). */
  private requery(): void {
    const query: ListQuery = this.state.open ? queryOf(this.state.filter) : {};
    if (this.feed.setQuery(query)) void this.refresh(true, true);
  }

  /** Enter on a row: a sub-agent's session opens read-only (IC-26). */
  private async openRow(id: string): Promise<void> {
    const entry = this.entries().find((one) => one.id === id);
    if (entry?.child) return this.openChild(entry);
    await this.switchTo(id);
  }

  /** A sub-agent of the session on screen is one of its Tasks: its log is
   * read and the Task shown. One of another session: that session opens. */
  private async openChild(entry: SessionEntry): Promise<void> {
    if (entry.parent !== this.currentId()) {
      if (!entry.parent) return this.opts.toast(CHILD_IN_TASKS);
      await this.switchTo(entry.parent);
      return this.opts.toast(CHILD_ELSEWHERE);
    }
    try {
      await this.opts.host.request("inspect_subagent", { session_id: entry.id, after_id: 0, limit: CHILD_PAGE_LIMIT }, LIST_TIMEOUT_MS);
    } catch (err) {
      return this.opts.toast(`could not read the sub-agent's log: ${failureText(err)}`);
    }
    if (this.opts.openTask && entry.agent) this.opts.openTask(entry.agent);
    else this.opts.toast(CHILD_IN_TASKS);
  }

  /**
   * `/tab next|prev|<n>|close|reopen` (audit slash A5, keys C17,
   * 2026-12-24): sessions are the answer to chat tabs. `next` and `prev`
   * go round the inbox's rows; `<n>` is its n-th row; `close` and `reopen`
   * go to the session left last (no session is closed by leaving it).
   */
  async tab(verb: "next" | "prev" | "jump" | "close" | "reopen", index = 0): Promise<void> {
    const target = this.tabTarget(verb, index);
    if (target.id === undefined) return this.opts.toast(target.why);
    if (target.id === this.currentId()) return this.opts.toast("that session is already on screen");
    await this.switchTo(target.id);
  }

  private tabTarget(verb: "next" | "prev" | "jump" | "close" | "reopen", index: number): { id: string; why?: undefined } | { id?: undefined; why: string } {
    const rows = inboxRows({ entries: this.entries(), live: this.live(), currentId: this.currentId() }).filter((row) => !row.child);
    if (verb === "jump") {
      const row = nthRow(rows, index);
      return typeof row === "string" ? { why: row } : { id: row.id };
    }
    if (verb === "close" || verb === "reopen") {
      const back = this.leftOrder.findLast((id) => id !== this.currentId());
      return back === undefined ? { why: NONE_LEFT } : { id: back };
    }
    return this.neighbour(verb === "next" ? 1 : -1);
  }

  /** The row after or before the session on screen, round the list. The
   * open sessions keep the order they were opened in here (the page puts
   * the one on screen first, which would make `prev` after `next` go
   * somewhere else). */
  private neighbour(step: 1 | -1): { id: string; why?: undefined } | { id?: undefined; why: string } {
    const rows = inboxRows({ entries: this.entries(), live: this.live(false), currentId: this.currentId() }).filter((row) => !row.child);
    if (rows.length < 2) return { why: ONLY_SESSION };
    const at = Math.max(0, rows.findIndex((row) => row.current));
    return { id: (rows[(at + step + rows.length) % rows.length] as InboxRow).id };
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
    if (this.offersVenue()) return this.chooseVenue();
    this.loading = true;
    this.opts.onChange();
    try {
      await this.opts.host.request("initialize", {}, LIST_TIMEOUT_MS);
      this.state = closeInbox(this.state);
      this.requery();
      this.switched("");
      this.opts.toast(NEW_STARTED);
    } catch (err) {
      this.switched(`could not start a new session: ${failureText(err)}`);
    }
  }

  /** IC-22 (keys C33): with the server's journal reachable a new session
   * may run there, so the venue is asked first; with none it starts here. */
  private offersVenue(): boolean {
    return this.opts.command !== undefined && this.feed.remote()?.available === true;
  }

  /** The venue choice is the frozen `/sessions new`: its picker says why a
   * choice is off, asks the web access, and sends `initialize { venue }`. */
  private chooseVenue(): void {
    this.state = closeInbox(this.state);
    this.requery();
    this.opts.onChange();
    this.opts.command?.(NEW_WITH_VENUE);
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
    const rows = this.rows();
    chord = this.menuChord(chord, rows);
    if (this.refusedRename(chord, rows)) return true;
    const result = applyInboxKey(this.state, chord, rows, { more: this.feed.full() });
    const changed = result.state !== this.state;
    this.state = result.state;
    if (changed) this.requery();
    if (result.effect) this.runners[result.effect.kind](result.effect);
    if (changed || result.effect) this.opts.onChange();
    return true;
  }

  /** Ctrl+R on a row that has no name to change here (IC-25): the reason. */
  private refusedRename(chord: string, rows: readonly InboxRow[]): boolean {
    if (chord !== INBOX_KEYS.rename || this.state.rename !== null || this.state.menu) return false;
    const row = selectedRow(this.state, rows);
    const refusal = row ? renameRefusal(this.entryOf(row.id)) : "";
    if (refusal !== "") this.opts.toast(refusal);
    return refusal !== "";
  }

  /** `.` opens the row's menu with a filter typed too, as on every list
   * (2026-12-25); with no row it is a character of the filter. */
  private menuOverFilter(chord: string, rows: readonly InboxRow[]): boolean {
    const row = selectedRow(this.state, rows);
    if (chord !== INBOX_KEYS.menu || this.state.filter === "" || this.state.rename !== null || this.state.menu || !row) return false;
    this.state = { ...this.state, selectedId: row.id, menu: true };
    this.opts.onChange();
    return true;
  }

  /** The row of the open `.` menu that Enter runs. */
  private menuAt = 0;

  /** The key the reducer gets (2026-12-25: the menu had letters only). In
   * the open menu the arrows, Enter and the digits work as in every other
   * menu (`../menu/model.ts`): a chosen row answers with its letter, the
   * rename with its own key. So do the two answers
   * of a question. */
  private menuChord(chord: string, rows: readonly InboxRow[]): string {
    const items = this.menuItems(rows);
    if (items.length === 0) {
      this.menuAt = 0;
      return this.menuOverFilter(chord, rows) ? "" : chord;
    }
    const { menu, run } = menuKey({ title: "", items, selected: this.menuAt }, chord);
    this.menuAt = menu?.selected ?? 0;
    if (run !== undefined) return this.menuRun(run, rows);
    if (menu === null) return "escape";
    this.opts.onChange();
    return chord;
  }

  /** The key that runs a menu row: its letter; the rename's is Ctrl+R, with
   * the menu closed. */
  private menuRun(letter: string, rows: readonly InboxRow[]): string {
    // In a question the same letter is `no, leave it`.
    if (letter !== RENAME_LETTER || this.state.confirm !== undefined) return letter;
    this.state = applyInboxKey(this.state, "escape", rows).state;
    return INBOX_KEYS.rename;
  }

  /** The rows of the open menu that can be chosen: its verbs, or the two
   * answers of its question. */
  private menuItems(rows: readonly InboxRow[]): MenuItem[] {
    const facts = this.selectedFacts(rows);
    return this.state.menu && facts ? menuItemsOf(this.menuRowsOf(facts)) : [];
  }

  private entryOf(id: string): SessionEntry | undefined {
    return this.entries().find((one) => one.id === id);
  }

  /** What the `.` menu and the detail line read of the selected row. */
  private selectedFacts(rows: readonly InboxRow[]): VerbFacts | undefined {
    const row = selectedRow(this.state, rows);
    return row ? { entry: this.entryOf(row.id), current: row.current } : undefined;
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

  /** Every retained session of this console's runtime, the current one
   * first; `currentFirst` false: in the order they were opened. */
  live(currentFirst = true): LiveSession[] {
    const host = this.opts.host;
    const all = host.viewState === undefined ? [host.view()] : sessionViews(host.viewState());
    const current = host.sessionId();
    const views = currentFirst ? [...all.filter((view) => view.session.id === current), ...all.filter((view) => view.session.id !== current)] : all;
    return liveSessions(views, new Set([BOOT_SID])).map((one) => this.withName(one));
  }

  /** The header and terminal title read the same core selector as Tasks. */
  private counts(): Attention {
    const host = this.opts.host;
    return host.viewState === undefined ? sessionAttention(host.view()) : attention(host.viewState(), host.view().session.id);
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
    // A list asked for with `children` or `archived` is not the recent one.
    const conversations = this.entries().filter((entry) => !entry.child && !entry.archived);
    return recentSessions(conversations, { currentId: this.currentId(), project: this.opts.host.view().session.project });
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
    if (error !== "") return { kind: hasRows ? "stale" : "error", text: error, retry: KEY.retry };
    // IC-21: the list is good, and it is this machine's only.
    const remote = this.feed.remote();
    return serverDown(remote) && hasRows ? { kind: "degraded", text: `${SERVER_UNAVAILABLE}: ${remote.reason}` } : undefined;
  }

  /** The header's word: `loading` while the list or a switch is on its way. */
  private chip(status: PaneState | undefined): PaneStateKind | undefined {
    return this.feed.loading() || this.loading ? "loading" : status?.kind;
  }

  /** The inbox as a pane (`../pane.ts`): its rows, its filter (or rename)
   * row for the composer's place, its keys, and `f1 help`: on this page `?`
   * is typed text, so F1 is the help key (`../keys-vocab.ts`, rule 5; UX
   * review 2026-12-30, persona-20: the page named none and F1 did nothing). */
  private pane(width: number, room: number, now: number): Pane {
    const rows = this.rows();
    const status = this.status(this.entries().length > 0 || this.live().length > 0);
    const tzOffsetMin = this.opts.tzOffsetMin?.() ?? 0;
    const facts = this.selectedFacts(rows);
    // The `.` menu's verbs stand where the detail does: the footer holds
    // three keys, and showed two of seven (frames, 2026-12-25).
    const detail = this.state.menu ? this.menuRowsOf(facts) : facts?.entry ? entryFacts(facts.entry, { now, tzOffsetMin }) : [];
    const more = this.feed.full() && rows.length > 0;
    const lines = inboxLines({ rows, state: this.state, width, height: room + 1, now, glyphs: activeGlyphOptions(), tzOffsetMin, status, detail, more, menuAt: this.menuAt });
    return {
      crumbs: [SESSIONS_CRUMB],
      state: this.chip(status),
      body: lines.slice(0, -1),
      prompt: lines.at(-1)?.spans ?? [],
      keys: inboxFooterKeys(this.state, { rows: rows.length, failed: this.feed.listError() !== "", verbs: menuFooter(facts) }),
      help: helpKey("typing"),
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
  private async runVerb(effect: { verb: SessionVerb; id: string; confirmed?: true }): Promise<void> {
    const entry = this.entryOf(effect.id);
    // IC-25: a verb the row cannot take says why; before, the server's error did.
    const refusal = verbRefusal(effect.verb, { entry, current: effect.id === this.currentId() });
    if (refusal !== "") return this.opts.toast(refusal);
    if (effect.verb === "serve") return this.runOnServer();
    const call = verbCall(effect.verb, effect.id, entry);
    // 2026-12-25: archive and stop ask first, as in Tasks and the viewers.
    if (!effect.confirmed && questionOf(call.method) !== undefined) return this.ask(effect);
    try {
      const result = await this.opts.host.request(call.method, call.params, call.timeoutMs ?? VERB_TIMEOUT_MS);
      this.opts.toast(await this.verbDone(effect, call, result));
      void this.refresh(true, true);
    } catch (err) {
      this.opts.toast(`${call.what} failed: ${failureText(err)}`);
    }
  }

  /** The menu again, asking about one verb of its row. */
  private ask(effect: { verb: SessionVerb; id: string }): void {
    this.state = { ...this.state, selectedId: effect.id, menu: true, confirm: effect.verb };
    this.opts.onChange();
  }

  /** What the open menu's rows say: its question, or the row's verbs. */
  private menuRowsOf(facts: VerbFacts | undefined): string[] {
    const verb = this.state.confirm;
    if (facts === undefined) return [THAT_CHANGED];
    if (verb === undefined) return verbHints(facts).slice(0, -1);
    return questionHints(questionOf(verbCall(verb, "", facts.entry).method) ?? "", verb);
  }

  /** `s` (IC-23): the frozen `/venue start` moves the session on screen to
   * the server (its source picker is one of the mounted overlays). */
  private runOnServer(): void {
    if (!this.opts.command) return this.opts.toast(`type ${RUN_ON_SERVER} to run this session on the server`);
    this.state = closeInbox(this.state);
    this.requery();
    this.opts.onChange();
    this.opts.command(RUN_ON_SERVER);
  }

  /** The toast of a verb that worked; an export is written to a file first
   * (IC-27: under the classic front-matter, from the reply and the row). */
  private async verbDone(effect: { verb: SessionVerb; id: string }, call: VerbCall, result: unknown): Promise<string> {
    if (effect.verb !== "export") return `${call.what} ${effect.id.slice(0, 8)}`;
    const file = `r4-session-${effect.id.slice(0, 8)}.md`;
    await (this.opts.writeFile ?? defaultWrite)(file, exportDocument(effect.id, this.entryOf(effect.id), result, new Date(this.opts.now())));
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
    this.leftOrder = [...this.leftOrder.filter((one) => one !== id), id];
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
    this.requery();
  }
}
