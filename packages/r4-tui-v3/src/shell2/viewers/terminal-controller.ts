/**
 * The interactive terminal in the running app (audits T1, T2, T3, slash A2,
 * keys C28; 2026-12-24): a viewer of kind `shell` over the classic PTY
 * session class (`../../terminal/pty-session.ts`): one shell per console; it
 * outlives the viewer, so `/term` shows the same shell again. A new shell is
 * a new session object, never a respawn in the old one: the exit of a killed
 * shell arrives later and marks whatever its object then holds as exited
 * (found 2026-12-24; the classic `/term new` is saved by its remount delay).
 *
 * Not pure: it holds who has the keys (`typing`), the question a
 * destructive verb asks first (`confirm`), and it sizes the PTY to the
 * viewer. The decisions are in `terminal-keys.ts` (a key), `terminal-frame.ts`
 * (the rows) and `terminal-rows.ts` (the buffer).
 *
 * | Typed | Does |
 * |---|---|
 * | `/term` | shows the terminal; the keys go to the shell |
 * | `/term new` | a fresh shell: asks first while one runs (its buffer is lost) |
 * | `/term kill` | ends the shell and closes the viewer: asks first while one runs |
 * | `/term share [lines]` | the last lines (40; at most 500) to the agent as the next message |
 * | `/term send` | writes Ctrl+] to the shell (the chord itself leaves the shell) |
 */

import { type Accessor, createSignal, onCleanup } from "solid-js";
import { TerminalSession } from "../../terminal/pty-session";
import { TERM_SHARE_DEFAULT_LINES, TERM_SHARE_MAX_CHARS, TERM_SHARE_MAX_LINES, formatTermShareForAgent } from "../../terminal/share";
import { activeGlyphOptions } from "../settings/active";
import {
  type ShellConfirm,
  type ShellFace,
  type ShellFrameInput,
  type ShellStatus,
  type ShellWindow,
  shellFooterKeys,
  shellPromptText,
  shellSize,
  shellTarget,
  shellWindow,
} from "./terminal-frame";
import { SHELL_TOGGLE_BYTE, SHELL_TOGGLE_CHORD, type ShellCommand, type ShellKey, shellCommand, shellTypingKey, shellViewScroll } from "./terminal-keys";
import { type ShellBuffer, shellLines } from "./terminal-rows";
import type { ViewerState, ViewerTarget } from "./types";

/** What the terminal reads of the PTY session (`TerminalSession` has it; a
 * test passes its own). */
export interface ShellSession {
  cols: number;
  rows: number;
  scrollOffset: number;
  /** Changes with every buffer or state change (a Solid signal). */
  revision(): number;
  status(): { state: ShellStatus; exitCode?: number; reason?: string };
  readonly buffer: ShellBuffer | null;
  readonly alternateActive: boolean;
  readonly applicationCursorKeys: boolean;
  cursorPosition(): { x: number; y: number } | null;
  xtermBaseY(): number | null;
  ensure(cols: number, rows: number): void;
  resize(cols: number, rows: number): void;
  write(bytes: string): void;
  paste(bytes: string): void;
  scrollBy(steps: number): void;
  restart(): void;
  kill(): void;
  captureText(maxLines: number): string | null;
}

export interface TerminalDeps {
  state: Accessor<ViewerState | null>;
  open(target: ViewerTarget): void;
  close(): void;
  sessionId(): string;
  toast(text: string): void;
  /** Send text to the agent as a relay turn (`/term share`); false or
   * absent: it could not be sent. */
  relay?(text: string): boolean;
  /** The viewer has the keys (not the composer, not the Tasks list);
   * absent: it has them while it is open. */
  focused?(): boolean;
  /** A fresh PTY session (the first shell, and each `new`); default the
   * classic `TerminalSession`. */
  newSession?: () => ShellSession;
}

export interface TerminalController {
  /** A typed `/term …` (and the verbs of the menu, which are typed forms). */
  command(args: string): boolean;
  /** One key before every other layer: true when the shell (or the
   * terminal's question) took it. */
  capture(key: ShellKey): boolean;
  /** A paste while the shell has the keys: true when it went to the shell. */
  paste(text: string): boolean;
  /** A chord of the viewer while it is not typing (and the wheel): true
   * when the terminal used it. */
  chord(chord: string): boolean;
  /** The viewer's rows; null when the viewer shows something else. */
  frame(state: ViewerState, input: ShellFrameInput): ShellWindow | null;
  /** The footer keys; null when the viewer shows something else. */
  footerKeys(state: ViewerState | null): readonly string[] | null;
  /** The words of the pane's prompt row on a whole page; null as above. */
  promptText(state: ViewerState | null): string | null;
  /** The keys go to the shell. */
  typing(): boolean;
}

export const NOTHING_TO_SHARE = "nothing to share: no terminal yet (/term opens one)";
export const EMPTY_TO_SHARE = "nothing to share: the terminal is empty";
export const SHARE_NOT_SENT = "the terminal lines were not sent: no session to send them to";
/** The PTY is never sized below this: xterm drops its buffer when a
 * transient layout reports a tiny box (classic `terminal-pane.tsx`). */
export const SHELL_MIN_COLS = 10;
export const SHELL_MIN_ROWS = 3;

function isShell(state: ViewerState | null): state is ViewerState {
  return state !== null && state.target.kind === "shell";
}

/** The last lines of the buffer, as the classic `/term share` bounds them. */
function captureShare(session: ShellSession, lines: number | undefined): { text: string; lineCount: number; truncatedChars: boolean } | string {
  const wanted = Math.min(Math.max(1, Math.floor(lines ?? TERM_SHARE_DEFAULT_LINES)), TERM_SHARE_MAX_LINES);
  const raw = session.captureText(wanted);
  if (raw === null) return NOTHING_TO_SHARE;
  if (raw.trim() === "") return EMPTY_TO_SHARE;
  const truncatedChars = raw.length > TERM_SHARE_MAX_CHARS;
  const text = truncatedChars ? raw.slice(-TERM_SHARE_MAX_CHARS) : raw;
  return { text, lineCount: text.split("\n").length, truncatedChars };
}

export function createTerminalController(deps: TerminalDeps): TerminalController {
  const make = deps.newSession ?? ((): ShellSession => new TerminalSession() as unknown as ShellSession);
  const [current, setCurrent] = createSignal<ShellSession>(make());
  const [typing, setTyping] = createSignal(false);
  const [confirm, setConfirm] = createSignal<ShellConfirm>("");
  const shown = (): boolean => isShell(deps.state());
  const running = (): boolean => current().status().state === "running";
  const focused = (): boolean => deps.focused?.() ?? true;
  // The shell ends with the console (classic `app.tsx`).
  onCleanup(() => current().kill());

  const show = (): void => {
    // A question left on a terminal that was closed is not asked again: the
    // next Enter would have answered it (2026-12-25).
    setConfirm("");
    if (!shown()) deps.open(shellTarget(deps.sessionId()));
    setTyping(true);
  };

  /** Give the PTY the viewer's size. A shell that ended keeps its last
   * screen (no respawn on a resize); a tiny box is a layout on its way. */
  const fit = (cols: number, rows: number): void => {
    if (!shown() || cols < SHELL_MIN_COLS || rows < SHELL_MIN_ROWS) return;
    const session = current();
    const state = session.status().state;
    if (state === "unsupported") return;
    if (state === "idle") return session.ensure(cols, rows);
    // Only a real change: a resize writes the revision this frame reads,
    // and a frame that sized the PTY every time would never settle.
    if (session.cols !== cols || session.rows !== rows) session.resize(cols, rows);
  };

  const face = (cols: number, rows: number): ShellFace => {
    current().revision();
    const status = current().status();
    const buffer = current().buffer;
    const top = current().alternateActive ? 0 : Math.max(0, (current().xtermBaseY() ?? 0) - current().scrollOffset);
    const cursor = current().scrollOffset > 0 ? null : current().cursorPosition();
    const lines = buffer === null ? [] : shellLines(buffer, { cols, rows, top, cursor, typing: typing() && focused(), ascii: activeGlyphOptions().ascii === true });
    return {
      lines,
      status: status.state,
      ...(status.exitCode === undefined ? {} : { exitCode: status.exitCode }),
      ...(status.reason === undefined ? {} : { reason: status.reason }),
      scrolled: current().scrollOffset,
      typing: typing(),
      confirm: confirm(),
    };
  };
  /** The face for the keys and the prompt: no rows are read. */
  const bare = (): ShellFace => ({ ...face(0, 0), lines: [] });

  /** A fresh shell at the size the old one had. */
  const restart = (): void => {
    const old = current();
    old.kill();
    const next = make();
    setCurrent(next);
    next.ensure(old.cols, old.rows);
    setTyping(true);
  };
  const kill = (): void => {
    current().kill();
    // A fresh object for the next `/term`: the killed shell's exit must not reach it.
    setCurrent(make());
    setTyping(false);
    if (shown()) deps.close();
    deps.toast("the shell ended");
  };
  const CONFIRMED: Readonly<Record<Exclude<ShellConfirm, "">, () => void>> = { new: restart, kill };

  /** A destructive verb: at once when no shell runs, else after its Enter. */
  const ask = (what: Exclude<ShellConfirm, "">): void => {
    if (!running()) return CONFIRMED[what]();
    show();
    setConfirm(what);
  };
  /** A key while the question is on the prompt row: Enter (or y) does it,
   * Esc (or n) keeps the shell; any other key waits. */
  const answer = (chord: string): boolean => {
    const what = confirm();
    if (what === "") return false;
    if (chord === "enter" || chord === "return" || chord === "y") {
      setConfirm("");
      CONFIRMED[what]();
    } else if (chord === "escape" || chord === "n") setConfirm("");
    return true;
  };

  const share = (lines: number | undefined): void => {
    const capture = captureShare(current(), lines);
    if (typeof capture === "string") return deps.toast(capture);
    if (deps.relay?.(formatTermShareForAgent(capture)) !== true) return deps.toast(SHARE_NOT_SENT);
    const cut = capture.truncatedChars ? " (the last 20000 characters)" : "";
    deps.toast(`shared ${capture.lineCount} terminal lines with the agent${cut}`);
  };

  const RUN: { readonly [K in ShellCommand["verb"]]: (command: Extract<ShellCommand, { verb: K }>) => void } = {
    open: show,
    new: () => {
      show();
      ask("new");
    },
    kill: () => (current().status().state === "idle" ? deps.toast("no shell is running") : ask("kill")),
    send: () => current().write(SHELL_TOGGLE_BYTE),
    share: (command) => share(command.lines),
    usage: (command) => deps.toast(command.message),
  };

  const writeKey = (key: ShellKey): boolean => {
    const action = shellTypingKey(key, { alternate: current().alternateActive, applicationCursorKeys: current().applicationCursorKeys, rows: current().rows });
    if (action.kind === "pass") return false;
    if (action.kind === "leave") setTyping(false);
    else if (action.kind === "scroll") current().scrollBy(action.rows);
    else current().write(action.bytes);
    return true;
  };

  return {
    typing,
    command: (args) => {
      const command = shellCommand(args);
      RUN[command.verb](command as never);
      return true;
    },
    capture: (key) => {
      const now = deps.state();
      if (!isShell(now) || now.menu !== undefined || !focused()) return false;
      if (confirm() !== "") return answer((key.name ?? "").toLowerCase());
      return typing() && running() ? writeKey(key) : false;
    },
    paste: (text) => {
      if (!shown() || !typing() || !running() || !focused()) return false;
      current().paste(text);
      return true;
    },
    chord: (chord) => {
      if (!shown()) return false;
      if (answer(chord)) return true;
      if (chord === "enter" && current().status().state === "exited") return (restart(), true);
      if (chord === SHELL_TOGGLE_CHORD) return (setTyping(running()), true);
      const rows = shellViewScroll(chord, current().rows);
      if (rows !== 0) current().scrollBy(rows);
      return rows !== 0;
    },
    frame: (state, input) => {
      if (!isShell(state)) return null;
      const { cols, rows } = shellSize(input);
      // Sizing the PTY writes the session's revision: after this frame.
      queueMicrotask(() => fit(cols, rows));
      return shellWindow(state, face(cols, rows), input);
    },
    footerKeys: (state) => (isShell(state) ? shellFooterKeys(state, bare()) : null),
    promptText: (state) => (isShell(state) ? shellPromptText(bare()) : null),
  };
}
