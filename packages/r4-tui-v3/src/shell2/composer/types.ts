/**
 * The composer seam (UI overhaul plan 2026-11-24, lane UX-S2).
 *
 * The composer reads a few facts from its host (`ComposerHost`), tells the
 * host what the user asked for (`ComposerEvents`) and reaches everything
 * else through ports (`ComposerPorts`). It imports no store: the shell
 * (UX-S1), the dock (UX-S3) and the command lane (UX-S6c) plug in here.
 */

/** ADR-104 D-1: the one session mode. */
export type ComposerMode = "chat" | "plan" | "autopilot";

/** What the composer reads from its host. Plain functions: a Solid accessor,
 * a store getter and a test stub all fit. */
export interface ComposerHost {
  /** A turn runs in the Thread on screen: Enter queues, Esc Esc stops. */
  busy(): boolean;
  /** Queued messages, oldest first. The host owns the queue (the session
   * runtime, or the server lane for a remote session). */
  queued(): readonly string[];
  mode(): ComposerMode;
  /** The canonical session behind mode(); absent in isolated composer tests. */
  sessionId?(): string;
  /** A label when the Thread on screen cannot be typed into
   * (`read-only child · esc back`); null or absent when it can. */
  readOnly?(): string | null;
  /** A `!command` of this console still runs: Ctrl+C stops it before it
   * does anything else (2026-12-24, audit G18). */
  shellRunning?(): boolean;
  /** When the last turn of the session on screen ended (the clock of
   * `ports.now`); null or absent: no turn ended here. A stop key pressed
   * just after is late: it does nothing (2026-12-30, persona-07). */
  turnEndedAt?(): number | null;
}

/** What the user asked for. The first five are required: a composer without
 * them cannot send, queue, stop or switch mode. */
export interface ComposerEvents {
  /** Enter on an idle session. True: the host took the message (sent or
   * queued); the composer empties its draft and notes its history. False:
   * refused; the draft stays and the host says why in a toast. */
  onSend(text: string): boolean;
  /** Enter while a turn runs. The same answer as `onSend`. */
  onQueue(text: string): boolean;
  /** Up on an empty composer with messages queued: the host removes the
   * LAST queued message and returns its text (a promise for a server-owned
   * queue); undefined when nothing was taken. */
  onTakeBack(): string | undefined | Promise<string | undefined>;
  /** The Esc chord completed while a turn ran. */
  onStop(): void;
  /** Shift+Tab: the mode after `host.mode()` in chat → plan → autopilot. */
  onModeCycle(next: ComposerMode): void;
  /** `!command`: the host runs it (and relays the result into the session). */
  onShell?(command: string): void;
  /** A notice that stays in the footer until the next key (autopilot);
   * null removes it. */
  onNotice?(text: string | null): void;
  /** A 2 s toast: the armed Esc hint, the quit hint, a refused action. */
  onToast?(text: string): void;
  /** Enter on a draft with no text (the shell restarts a bridge that is
   * down). Every Enter is the composer's, so the host never reads it from
   * the keyboard and no key press is handled twice. */
  onEnterEmpty?(): void;
  /** Esc that no composer layer used: close a page, go up one Task level.
   * True: it closed something, so this Esc is not the first of an Esc Esc
   * rewind (review R3). */
  onEscape?(): boolean | void;
  /** Tab on an empty composer; `direct` for Ctrl+Up, which goes to the
   * Thread whatever the draft holds and whatever is drawn beside it
   * (2026-12-24, keys audit row 9: the classic message cursor). */
  onFocusThread?(direct?: boolean): void;
  /** Ctrl+C while `host.shellRunning()`: stop the local `!command`. */
  onStopShell?(): void;
  /** Ctrl+Enter with messages queued: stop the running turn and send the
   * queued messages now (2026-12-24, audit G20). */
  onSendQueuedNow?(): void;
  /** Ctrl+B while a turn runs: the user goes on and is told when it ends
   * (2026-12-24, keys audit row 2). */
  onBackground?(): void;
  /** `?` on an empty composer. */
  onHelp?(): void;
  /** Ctrl+C twice on an empty composer. */
  onQuit?(): void;
  /** A global chord of the plan's key map that reached the composer
   * (`ctrl+t`, `ctrl+k`, `ctrl+g`, `ctrl+o`, `ctrl+p`, `f1`). The composer
   * never lets its text input act on them. */
  onGlobalKey?(chord: string): void;
}

/** The component's props: the shell needs only host, events, focus, width
 * and showQueued; ports and onModel let a host or a test drive it further. */
export interface ComposerProps {
  host: ComposerHost;
  events: ComposerEvents;
  /** Replace any default port (history file, frozen slash catalog, …). */
  ports?: Partial<ComposerPorts>;
  /** The composer owns the keys (default true). False while a page, a
   * menu or an Ask card has them. */
  focused?: boolean;
  /** False: the placeholder is not drawn. While an overlay has the keys
   * `Message R4…` invites typing that goes elsewhere (UX review 2026-12-30,
   * rubric-07). */
  invite?: boolean;
  /** Columns (default: the terminal width). */
  width?: number;
  /** Draw the queued rows above the prompt (default true). False when the
   * dock draws them. */
  showQueued?: boolean;
  /** The model, once: the host calls `setDraft` on it. */
  onModel?: (model: ComposerModel) => void;
}

/** One key, as OpenTUI's KeyEvent carries it (a subset, so tests and the
 * headless harness can build one). */
export interface ComposerKey {
  name: string;
  ctrl?: boolean;
  shift?: boolean;
  meta?: boolean;
  option?: boolean;
  sequence?: string;
}

/** The text surface. The console binds OpenTUI's textarea, the headless
 * harness an in-memory buffer. */
export interface EditorPort {
  text(): string;
  /** Replace the draft; the caret goes to string index `caret` (default:
   * the end). */
  setText(text: string, caret?: number): void;
  /** Insert at the caret. */
  insert(text: string): void;
}

/** Shared prompt history (default: `lib/prompt-history.ts`). */
export interface HistoryPort {
  /** Oldest → newest. */
  list(): string[];
  /** False when the line was refused (empty, or it holds a credential). */
  append(text: string): boolean;
}

export interface SlashSuggestion {
  /** Without the slash; a sub row reads `teamup list`. */
  name: string;
  help: string;
  /** Running it bare would only ask for arguments: Enter completes it into
   * the draft instead. */
  needsArgs: boolean;
  /** Typed in full with nothing after it, it still runs (2026-12-25): bare
   * `/btw` shows the side questions again. */
  bareRuns?: true;
  /** Other names of the command: the highlighted row runs on Enter only
   * when its name or one of these continues what was typed. */
  aliases?: string[];
}

export type SlashOutcome =
  | { kind: "handled" }
  | { kind: "insert"; text: string }
  | { kind: "error"; message: string };

/** Slash commands (default: `slash-adapter.ts` over the frozen
 * `commands/slash.ts`). */
export interface SlashPort {
  /** Load the catalog; `suggest` and `isExact` answer from what is loaded. */
  prime?(): Promise<void>;
  /** Completion rows for a draft that starts with `/`. */
  suggest(line: string): SlashSuggestion[];
  /** `name` (no slash) is a command or an alias, exactly. */
  isExact(name: string): boolean;
  dispatch(line: string): void | SlashOutcome | Promise<void | SlashOutcome>;
  /** The command a mistyped `name` (no slash) most likely meant; undefined:
   * none near enough, or the port cannot say. */
  nearest?(name: string): string | undefined;
  /** The argument hint for a draft (`/login <token> — …`); null: none.
   * `rows` is how many completion rows the draft has. */
  hint?(line: string, rows: number): string | null;
}

export interface MentionCandidate {
  path: string;
}

/** `@file` completion (default: `lib/file-mentions.ts` on the cwd). */
export interface MentionPort {
  rank(query: string): MentionCandidate[];
}

export type ExternalEditResult = { ok: true; text: string } | { ok: false; error: string };

/** `$VISUAL` / `$EDITOR` (default: `lib/external-editor.ts`). */
export interface ExternalEditorPort {
  edit(text: string): ExternalEditResult;
}

export interface ComposerPorts {
  history: HistoryPort;
  slash: SlashPort;
  mentions: MentionPort;
  externalEditor: ExternalEditorPort;
  now(): number;
  /** Esc taps that stop a turn (1..3; `R4_ESC_INTERRUPT_TAPS`). */
  escTaps: number;
}

export interface PopupRow {
  label: string;
  detail: string;
  /** An `@file` row: the path Tab or Enter puts in the draft. The label is
   * the file's name and the detail its directory, so a narrow popup cuts
   * the directory and never the name (2026-12-24, audit G36). */
  path?: string;
  /** The command takes arguments: the row is marked `…`. */
  needsArgs?: boolean;
}

export interface ComposerPopup {
  kind: "slash" | "mention";
  /** Every slash row (the renderer shows a window); at most `POPUP_LIMIT`
   * `@file` rows. */
  rows: PopupRow[];
  /** The highlighted row. -1: a slash list where no row is what was typed
   * (a mistyped name): none is marked and Enter runs none, until the user
   * moves to one (2026-12-30). */
  index: number;
  /** How many rows there are (the counter's `3 of 92`). */
  total: number;
  /** The user moved the highlight: Enter runs that row. */
  moved?: boolean;
  /** No row is highlighted because the typed name is no command: Enter
   * runs nothing. Absent with `index` -1: Enter runs the line as typed. */
  mistyped?: boolean;
}

/** What a renderer needs besides the draft text and the host's queue. */
export interface ComposerView {
  readOnly: string | null;
  placeholder: string;
  popup: ComposerPopup | null;
  /** The argument hint under the popup (`/login <token> — …`). */
  hint?: string | null;
  /** Ctrl+R: the draft is the query; `match` is the entry Enter takes. */
  search: { query: string; match: string | null } | null;
  /** The persistent notice (also sent through `onNotice`). */
  notice: string | null;
  /** The draft is a `!command`. */
  shell: boolean;
  /** Drafts parked with Ctrl+S (2026-12-24, audit G19). */
  stashed?: number;
}

export interface ComposerModel {
  /** One key. True: the composer used it, the text input must not. */
  key(key: ComposerKey): boolean;
  /** One paste. True: the composer inserted a chip for it. */
  paste(text: string): boolean;
  /** A key another layer used (a page, a viewer, a list, a menu): it is
   * a key between two Esc, so that pair is no rewind (2026-12-25). */
  keyElsewhere(): void;
  /** The text input changed (typing, native paste, deletion). */
  edited(): void;
  /** The host's mode changed. */
  modeChanged(mode: ComposerMode, previous: ComposerMode | undefined): void;
  /** Recompute the completion popup (the slash catalog finished loading). */
  refresh(): void;
  /** Put the model's draft back in the text input (the input was
   * remounted: a read-only Thread and back). */
  restore(): void;
  /** Replace the draft from outside (edit a message, a command's insert). */
  setDraft(text: string): void;
  /** The draft as the text input holds it now ("" when empty). The shell
   * reads it so an Ask never takes the keys while the user types (lane
   * UX-S3, plan section 2.3). */
  draft(): string;
  view(): ComposerView;
  /** Called after every change of `view()`; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}
