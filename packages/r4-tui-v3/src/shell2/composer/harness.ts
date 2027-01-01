/**
 * The composer without a terminal: the model on a string buffer, a stand-in
 * host that owns the queue, the mode and the turn, in-memory ports, and a
 * record of everything the composer asked for. Tests and other lanes drive
 * it with chords (`press("shift+tab")`) and read `lines()`.
 *
 * Nothing here touches the config home, the bridge or the classic store.
 */

import { type BufferEditor, createBufferEditor } from "./buffer-editor";
import { slashKey } from "./completion";
import { keyOf } from "./keys";
import { createComposerModel } from "./model";
import { composerLines } from "./render";
import type {
  ComposerEvents,
  ComposerHost,
  ComposerMode,
  ComposerModel,
  ComposerPorts,
  ExternalEditResult,
  HistoryPort,
  MentionPort,
  SlashOutcome,
  SlashPort,
  SlashSuggestion,
} from "./types";

/** History in memory, with the file port's rules: no blanks, no repeats. */
export function memoryHistoryPort(seed: readonly string[] = []): HistoryPort {
  let lines = [...seed];
  return {
    list: () => [...lines],
    append(text) {
      const trimmed = text.trim();
      if (!trimmed) return false;
      lines = [...lines.filter((line) => line !== trimmed), trimmed];
      return true;
    },
  };
}

export interface ListSlashPort extends SlashPort {
  /** The lines dispatched, in order. */
  dispatched: string[];
}

/** A slash port over a fixed list: rows are the commands the typed text is
 * a prefix of, in list order. */
export function listSlashPort(
  commands: readonly SlashSuggestion[],
  outcome: (line: string) => void | SlashOutcome = () => undefined,
): ListSlashPort {
  const dispatched: string[] = [];
  return {
    dispatched,
    suggest: (line) => commands.filter((command) => command.name.startsWith(slashKey(line))),
    isExact: (name) => commands.some((command) => command.name === name.toLowerCase()),
    dispatch(line) {
      dispatched.push(line);
      return outcome(line);
    },
  };
}

/** `@file` rows from a fixed list of paths (substring match). */
export function listMentionPort(paths: readonly string[]): MentionPort {
  return { rank: (query) => paths.filter((path) => path.includes(query)).map((path) => ({ path })) };
}

export interface HarnessState {
  busy: boolean;
  mode: ComposerMode;
  queued: string[];
  readOnly: string | null;
  /** A local `!command` runs. */
  shellRunning: boolean;
  /** The clock the Esc and Ctrl+C chords read (ms). */
  now: number;
  /** When the last turn ended by itself (`finishTurn`); null: none did. */
  turnEndedAt: number | null;
}

export interface ComposerHarnessOptions {
  state?: Partial<HarnessState>;
  history?: readonly string[];
  commands?: readonly SlashSuggestion[];
  files?: readonly string[];
  escTaps?: number;
  /** What `$EDITOR` returns for a draft (default: no editor is set). */
  editor?: (text: string) => ExternalEditResult;
  /** Leave `onShell` out: a host that cannot run shell commands. */
  noShell?: boolean;
  /** Replace or add events of the stand-in host (`onEnterEmpty`, which it
   * leaves out; an `onSend` that refuses). */
  events?: Partial<ComposerEvents>;
  ports?: Partial<ComposerPorts>;
}

export interface ComposerHarness {
  model: ComposerModel;
  editor: BufferEditor;
  state: HarnessState;
  /** Every event in order: `send:hello`, `queue:x`, `stop`, `mode:plan`, … */
  log: string[];
  sent: string[];
  toasts: string[];
  /** The persistent notice now (null: none). */
  notice(): string | null;
  slash: SlashPort;
  history: HistoryPort;
  /** Press chords in order: `enter`, `shift+tab`, `ctrl+r`, `a`. */
  press(...chords: string[]): void;
  /** Type text, one key per character (`\n` is Alt+Enter). */
  type(text: string): void;
  paste(text: string): void;
  text(): string;
  /** The composer's rows as text. */
  lines(width?: number): string[];
  /** Move the clock. */
  advance(ms: number): void;
  /** The running turn ended: the host sends the oldest queued message. */
  finishTurn(): void;
}

const NO_EDITOR: ExternalEditResult = { ok: false, error: "no editor" };

function harnessState(overrides: Partial<HarnessState> = {}): HarnessState {
  return { busy: false, mode: "chat", queued: [], readOnly: null, shellRunning: false, now: 1_000_000, turnEndedAt: null, ...overrides };
}

function harnessPorts(options: ComposerHarnessOptions, state: HarnessState): ComposerPorts {
  return {
    history: memoryHistoryPort(options.history),
    slash: listSlashPort(options.commands ?? []),
    mentions: listMentionPort(options.files ?? []),
    externalEditor: { edit: options.editor ?? (() => NO_EDITOR) },
    now: () => state.now,
    escTaps: options.escTaps ?? 2,
    ...options.ports,
  };
}

interface Recorder {
  log: string[];
  sent: string[];
  toasts: string[];
  notice: string | null;
}

/** The stand-in host's side of the seam: it owns the queue and the mode. */
function harnessEvents(state: HarnessState, rec: Recorder, onMode: (mode: ComposerMode) => void): ComposerEvents {
  const note = (entry: string) => rec.log.push(entry);
  return {
    onSend(text) {
      rec.sent.push(text);
      note(`send:${text}`);
      return true;
    },
    onQueue(text) {
      state.queued.push(text);
      note(`queue:${text}`);
      return true;
    },
    onTakeBack() {
      const taken = state.queued.pop();
      note(`takeback:${taken ?? ""}`);
      return taken;
    },
    onStop() {
      state.busy = false;
      note("stop");
    },
    onModeCycle(next) {
      note(`mode:${next}`);
      onMode(next);
    },
    onShell: (command) => note(`shell:${command}`),
    onNotice(text) {
      rec.notice = text;
    },
    onToast(text) {
      rec.toasts.push(text);
      note(`toast:${text}`);
    },
    onEscape: () => void note("escape"),
    onFocusThread: (direct) => note(direct ? "focus-thread:direct" : "focus-thread"),
    onStopShell() {
      state.shellRunning = false;
      note("stop-shell");
    },
    onSendQueuedNow() {
      note(`send-now:${state.queued.join("|")}`);
      state.queued.length = 0;
    },
    onBackground: () => note("background"),
    onHelp: () => note("help"),
    onQuit: () => note("quit"),
    onGlobalKey: (chord) => note(`global:${chord}`),
  };
}

export function createComposerHarness(options: ComposerHarnessOptions = {}): ComposerHarness {
  const state = harnessState(options.state);
  const rec: Recorder = { log: [], sent: [], toasts: [], notice: null };
  const editor = createBufferEditor();
  const ports = harnessPorts(options, state);
  const host: ComposerHost = {
    busy: () => state.busy,
    queued: () => state.queued,
    mode: () => state.mode,
    readOnly: () => state.readOnly,
    shellRunning: () => state.shellRunning,
    turnEndedAt: () => state.turnEndedAt,
  };
  const events: ComposerEvents = {
    ...harnessEvents(state, rec, (next) => {
      const previous = state.mode;
      state.mode = next;
      model.modeChanged(next, previous);
    }),
    ...options.events,
  };
  if (options.noShell) delete events.onShell;
  const model: ComposerModel = createComposerModel({ host, events, ports, editor });

  const pressOne = (chord: string) => {
    const key = keyOf(chord);
    if (model.key(key)) return;
    if (editor.key(key)) model.edited();
  };

  return {
    model,
    editor,
    state,
    log: rec.log,
    sent: rec.sent,
    toasts: rec.toasts,
    notice: () => rec.notice,
    slash: ports.slash,
    history: ports.history,
    press(...chords) {
      for (const chord of chords) pressOne(chord);
    },
    type(text) {
      for (const char of text) pressOne(char === "\n" ? "alt+enter" : char);
    },
    paste(text) {
      if (model.paste(text)) return;
      editor.insert(text);
      model.edited();
    },
    text: () => editor.text(),
    lines: (width = 80) => composerLines({ view: model.view(), text: editor.text(), queued: state.queued, width }),
    advance(ms) {
      state.now += ms;
    },
    finishTurn() {
      const next = state.queued.shift();
      state.busy = next !== undefined;
      if (next === undefined) state.turnEndedAt = state.now;
      if (next !== undefined) events.onSend(next);
    },
  };
}
