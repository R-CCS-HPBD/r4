/**
 * The composer's behaviour, without a renderer (UI overhaul plan
 * 2026-11-24 §2.7, lane UX-S2): what each key does, the queue and take-back
 * rule, history, paste chips, inline completion, the Esc chord and the mode
 * cycle. The text itself lives behind `EditorPort` (OpenTUI's textarea in
 * the console, a string buffer in the headless harness).
 *
 * The model keeps no conversation state: the host owns the queue, the mode
 * and the turn (`ComposerHost`), and hears what the user asked for
 * (`ComposerEvents`).
 */

import { ESC_INTERRUPT_WINDOW_MS, NO_CHORD, escArmedHint, tapEsc, type EscChord } from "../../lib/esc-interrupt";
import { CTRL_C_WINDOW_MS, CTRL_D_WINDOW_MS, DOUBLE_ESC_WINDOW_MS } from "../../lib/tui-parity";
import { collapseChipsOnBackspace } from "../../lib/mention-chips";
import { createPasteTracker } from "../../lib/paste-tracker";
import { PLACEHOLDER } from "../../../../r4-console-core/src/render";
import { applyMention, isSlashDraft, popupFor, slashCompletion, slashEnter, slashHint } from "./completion";
import { POPUP_ROWS } from "./render";
import { failedMark } from "../settings/active";
import { unknownCommandText } from "./slash-order";
import { createHistoryNav } from "./history-nav";
import { chordOf } from "./keys";
import type {
  ComposerEvents,
  ComposerHost,
  ComposerKey,
  ComposerMode,
  ComposerModel,
  ComposerPopup,
  ComposerPorts,
  ComposerView,
  EditorPort,
  SlashOutcome,
} from "./types";

/** Constant: the placeholder never carries status (plan §2.2). */
export { PLACEHOLDER };
/** Shown from the switch to autopilot until the next key (plan §2.7;
 * the wording follows ADR-104 amendment 3). */
export const AUTOPILOT_NOTICE =
  "autopilot: tools run without asking · deleting your files still asks · shift+tab changes mode";
export const QUIT_HINT = "press Ctrl+C again to quit";
export const QUIT_HINT_CTRL_D = "press Ctrl+D again to quit";
export const NO_SHELL_HINT = "shell commands are not available here";
/** Ctrl+C on an empty composer while a turn runs (shell2 parity, K1). */
export const STOPPING_HINT = "stopping the turn";
/** A stop key (Esc, Ctrl+C) this long after the turn ended was meant for
 * the turn: it is used up and says so. It never becomes the first key of a
 * rewind or of a quit (2026-12-30, persona-07). */
export const LATE_STOP_MS = 1_500;
export const LATE_STOP_HINT = "the turn had already ended · nothing to stop";
/** Ctrl+C again just after a stop, on text the stop put back in the
 * composer (or a draft that was there): the key was for the turn, so the
 * text is not cleared by it. */
export const STOPPED_KEPT_HINT = "the turn is already stopped · your text stays in the composer";
const STOP_CHORDS: ReadonlySet<string> = new Set(["escape", "ctrl+c"]);
/** Esc Esc on an idle, empty composer (classic rewind, C5). */
export const REWIND_LINE = "/rewind";

const MODE_ORDER: readonly ComposerMode[] = ["chat", "plan", "autopilot"];
/** The classic window (`lib/tui-parity.ts`): 2 s, was 1 s until 2026-12-04. */
export const QUIT_WINDOW_MS = CTRL_C_WINDOW_MS;
/** The plan's global chords: forwarded, never typed or used as edit keys. */
export const GLOBAL_CHORDS: ReadonlySet<string> = new Set(["ctrl+t", "ctrl+k", "ctrl+g", "ctrl+o", "ctrl+p", "f1"]);
/** Ctrl+Enter is a new line too, but only while nothing is queued: with a
 * queue it sends the queued messages now (`sendQueuedNow`, audit G20). */
const NEWLINE_CHORDS = ["shift+enter", "alt+enter", "ctrl+j"];
/** Ctrl+C while a local `!command` runs. */
export const STOPPING_SHELL_HINT = "stopping the shell command";
/** Esc on a typed draft (audit G34): it is cleared, and Up brings it back. */
export const DRAFT_CLEARED_HINT = "draft cleared · ↑ brings it back";
export const STASHED_HINT = "draft stashed · ^S on an empty line restores it";
export const NOTHING_STASHED_HINT = "nothing stashed";
export const RESTORED_HINT = "stashed draft restored";

/** chat → plan → autopilot → chat; an unknown mode goes to chat (ADR-104). */
export function nextMode(current: string): ComposerMode {
  const at = MODE_ORDER.indexOf(current as ComposerMode);
  return at === -1 ? "chat" : (MODE_ORDER[(at + 1) % MODE_ORDER.length] as ComposerMode);
}

export interface ComposerModelOptions {
  host: ComposerHost;
  events: ComposerEvents;
  ports: ComposerPorts;
  editor: EditorPort;
}

type KeyTable = Record<string, () => boolean>;

function isThenable<T>(value: unknown): value is Promise<T> {
  return typeof (value as { then?: unknown } | null | undefined)?.then === "function";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function commonPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return i;
}

export function createComposerModel(options: ComposerModelOptions): ComposerModel {
  const { host, events, ports, editor } = options;
  const pastes = createPasteTracker();
  const nav = createHistoryNav(ports.history);
  const listeners = new Set<() => void>();
  /** The draft as the model last saw it (the editor may be ahead of it
   * until `edited()` runs). */
  let last = editor.text();
  /** `@file` chips inserted by completion: one Backspace removes a whole chip. */
  let chips: string[] = [];
  let popup: ComposerPopup | null = null;
  let notice: string | null = null;
  let esc: EscChord = NO_CHORD;
  /** Esc taps right after a stop are swallowed (a mashed Esc must not
   * close the page under the user). */
  let swallowUntil = 0;
  /** The first Ctrl+C (or Ctrl+D) of a quit, on an idle, empty composer. */
  let quitArm: { chord: string; at: number } | null = null;
  /** The first Esc of a rewind, on an idle, empty composer. */
  let idleEsc: number | null = null;
  /** The argument hint of the slash draft (`/login <token> — …`). */
  let hint: string | null = null;
  /** A stop was asked of the running turn (Esc Esc or Ctrl+C). */
  let stopAsked = false;
  /** The last key that was no stop key (Esc, Ctrl+C): once the user did
   * something else after a turn, the next Esc or Ctrl+C is not a late stop. */
  let otherKeyAt = Number.NEGATIVE_INFINITY;
  /** When the user last asked for a stop. */
  let stopKeyAt = Number.NEGATIVE_INFINITY;
  /** Drafts parked with Ctrl+S, oldest first; they stack. */
  let stash: string[] = [];

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const setNotice = (text: string | null) => {
    if (text === notice) return;
    notice = text;
    events.onNotice?.(text);
    emit();
  };

  /** Put `text` in the editor as the model's own change: no popup opens
   * for it (a recalled `/command` must leave Up and Down to history). */
  const replace = (text: string, caret?: number) => {
    editor.setText(text, caret);
    last = text;
    popup = null;
    hint = null;
    emit();
  };

  const refresh = () => {
    popup = nav.search() ? null : popupFor(last, ports);
    hint = nav.search() ? null : slashHint(last, popup, ports.slash);
    emit();
  };

  /** Drop the draft, and the pastes and chips only this draft names. */
  const clear = () => {
    pastes.forget(last);
    chips = [];
    replace("");
  };

  /** One Backspace inside a paste chip or an `@file` chip removes the chip. */
  const collapse = (prev: string, next: string): string => {
    const afterPaste = collapseChipsOnBackspace(prev, next, pastes.tokens()).text;
    const result = collapseChipsOnBackspace(prev, afterPaste, chips);
    chips = result.chips;
    return result.text;
  };

  /** Bring the model up to the editor. The text input reports a change a
   * microtask after it happens, so every key and paste calls this first:
   * a key in the same input chunk as typed text acts on that text. A
   * read-only Thread has no editor: the model keeps the draft meanwhile. */
  const edited = () => {
    if (host.readOnly?.()) return;
    const next = editor.text();
    if (next === last) return;
    if (nav.search()) {
      nav.setQuery(next);
      last = next;
      emit();
      return;
    }
    const text = collapse(last, next);
    if (text !== next) editor.setText(text, commonPrefix(last, text));
    last = text;
    nav.reset();
    refresh();
  };

  const insert = (text: string) => {
    editor.insert(text);
    edited();
  };

  // ── send, queue, slash, shell ────────────────────────────────────────

  const settle = (outcome: void | SlashOutcome) => {
    if (!outcome) return;
    if (outcome.kind === "error") events.onToast?.(outcome.message);
    if (outcome.kind === "insert" && editor.text() === "") {
      replace(outcome.text);
      refresh();
    }
  };

  const dispatch = (line: string) => {
    const fail = (error: unknown) => events.onToast?.(errorText(error));
    try {
      const result = ports.slash.dispatch(line);
      if (isThenable<void | SlashOutcome>(result)) void result.then(settle, fail);
      else settle(result);
    } catch (error) {
      fail(error);
    }
  };

  const runSlash = (text: string): boolean => {
    const selected = popup?.kind === "slash" ? popup.index : -1;
    const chosen = popup?.kind === "slash" && popup.moved === true;
    const enter = isSlashDraft(text) ? slashEnter(text, selected, ports.slash, chosen) : { run: text };
    if ("complete" in enter) {
      replace(enter.complete);
      refresh();
      return true;
    }
    if ("unknown" in enter) {
      // Nothing runs and the draft stays (2026-12-30: it ran as typed, the
      // answer was `Unknown slash command` and the draft was gone).
      events.onToast?.(`${failedMark()} ${unknownCommandText(enter.unknown, enter.nearest, enter.tab && popup?.kind === "slash")}`);
      return true;
    }
    nav.note(enter.run);
    clear();
    dispatch(enter.run);
    return true;
  };

  const runShell = (text: string): boolean => {
    const command = text.slice(1).trim();
    if (!command) return true;
    if (!events.onShell) {
      events.onToast?.(NO_SHELL_HINT);
      return true;
    }
    nav.note(text);
    clear();
    events.onShell(command);
    return true;
  };

  const submit = (): boolean => {
    // The pasted text is sent, never its chip.
    const text = pastes.expand(last).trim();
    if (!text) {
      events.onEnterEmpty?.();
      return true;
    }
    if (text.startsWith("!")) return runShell(text);
    if (text.startsWith("/")) return runSlash(text);
    // The draft is offered, not given away: a refused message stays typed.
    const accepted = host.busy() ? events.onQueue(text) : events.onSend(text);
    if (!accepted) return true;
    nav.note(text);
    clear();
    return true;
  };

  // ── history, take-back ───────────────────────────────────────────────

  /** A message taken back is never lost: it goes above whatever was typed
   * while a server-owned queue answered. */
  const adoptTaken = (text: string | undefined) => {
    if (!text) return;
    const current = editor.text();
    replace(current ? `${text}\n${current}` : text);
  };

  const takeBack = () => {
    const taken = events.onTakeBack();
    if (isThenable<string | undefined>(taken)) void taken.then(adoptTaken, () => undefined);
    else adoptTaken(taken);
  };

  /** False: the draft is the user's own text, the key moves the caret. */
  const browse = (direction: -1 | 1): boolean => {
    if (last !== "" && !nav.browsing(last)) return false;
    const entry = nav.step(direction);
    if (entry !== null) replace(entry);
    return true;
  };

  const historyUp = (): boolean => {
    if (last === "" && host.queued().length > 0) {
      takeBack();
      return true;
    }
    return browse(-1);
  };

  const startSearch = (): boolean => {
    nav.startSearch(last);
    replace("");
    return true;
  };

  const endSearch = (accept: boolean): boolean => {
    replace(nav.endSearch(accept));
    return true;
  };

  // ── completion popup ─────────────────────────────────────────────────

  const movePopup = (step: -1 | 1): boolean => {
    if (!popup || popup.rows.length === 0) return false;
    const count = popup.rows.length;
    // From no highlighted row: Down is the first row, Up the last.
    const from = popup.index < 0 && step > 0 ? -1 : Math.max(0, popup.index);
    popup = { ...popup, index: (from + step + count) % count, moved: true };
    emit();
    return true;
  };

  /** PgUp, PgDn, Home, End on the list: a window at a time, or an end
   * (no wrap). */
  const jumpPopup = (to: (index: number, last: number) => number): boolean => {
    if (!popup || popup.rows.length === 0) return false;
    const lastRow = popup.rows.length - 1;
    popup = { ...popup, index: Math.max(0, Math.min(lastRow, to(popup.index, lastRow))), moved: true };
    emit();
    return true;
  };

  const completeMention = (open: ComposerPopup) => {
    const row = open.rows[open.index];
    const done = applyMention(last, row?.path ?? (row?.label ?? "").slice(1));
    if (!done) return;
    chips = [...chips, done.chip];
    replace(done.text);
  };

  const completeSelected = (): boolean => {
    const open = popup;
    if (!open) return false;
    if (open.kind === "mention") {
      completeMention(open);
      return true;
    }
    const text = slashCompletion(last, open.index, ports.slash);
    if (text === null) return true;
    replace(text);
    refresh();
    return true;
  };

  const dismissPopup = (): boolean => {
    popup = null;
    // A lone `/` only opened the menu: Esc takes it too, so the next words
    // are not `//word` sent as chat (review R10).
    if (editor.text() === "/") {
      replace("");
      refresh();
      return true;
    }
    emit();
    return true;
  };

  // ── Esc, Ctrl+C, mode, $EDITOR ───────────────────────────────────────

  /** Ask the host to stop the turn; remembered until the composer sees it idle. */
  const stop = (): void => {
    stopAsked = true;
    stopKeyAt = ports.now();
    events.onStop();
  };

  /** Esc while a turn runs: only the last tap of the chord stops it. */
  const tapStop = (now: number): boolean => {
    const step = tapEsc(esc, now, ports.escTaps);
    esc = step.chord;
    if (!step.fire) {
      events.onToast?.(escArmedHint(step.remaining));
      return true;
    }
    swallowUntil = now + ESC_INTERRUPT_WINDOW_MS;
    stop();
    return true;
  };

  /** Esc Esc on an idle, empty composer: the classic rewind (`/rewind`
   * through the slash port). The first Esc still does its job; an Esc that
   * closed a page, a viewer or a list is not the first of the pair (R3). */
  const idleEscape = (now: number): boolean => {
    const second = last === "" && idleEsc !== null && now - idleEsc <= DOUBLE_ESC_WINDOW_MS;
    if (second) {
      idleEsc = null;
      dispatch(REWIND_LINE);
      return true;
    }
    const closed = events.onEscape?.() === true;
    if (!closed && last.trim() !== "") return clearTyped();
    if (closed || last !== "") idleEsc = null;
    else if (lateStop(now)) idleEsc = null;
    else idleEsc = now;
    return true;
  };

  /** The turn ended a moment ago and no other key came since: this key
   * was a stop that came late. It is used up and says so. */
  const lateStop = (now: number): boolean => {
    const ended = host.turnEndedAt?.() ?? null;
    if (ended === null || otherKeyAt >= ended || now < ended || now - ended > LATE_STOP_MS) return false;
    events.onToast?.(LATE_STOP_HINT);
    return true;
  };

  /** Esc on a typed draft that closed nothing else (audit G34, as the
   * classic composer): the draft goes, and stays recallable with Up. */
  const clearTyped = (): boolean => {
    nav.note(pastes.expand(last));
    clear();
    idleEsc = null;
    events.onToast?.(DRAFT_CLEARED_HINT);
    return true;
  };

  const escape = (): boolean => {
    const now = ports.now();
    if (host.busy()) return tapStop(now);
    if (now < swallowUntil) return true;
    return idleEscape(now);
  };

  /** The second press of `chord` within `windowMs` quits; the first says so. */
  const armQuit = (chord: string, windowMs: number, text: string): boolean => {
    const now = ports.now();
    if (quitArm?.chord === chord && now - quitArm.at <= windowMs) {
      quitArm = null;
      events.onQuit?.();
      return true;
    }
    quitArm = { chord, at: now };
    events.onToast?.(text);
    return true;
  };

  /** A local `!command` runs: Ctrl+C stops it, whatever the draft holds
   * (the live line says `^C stop`), and never arms the quit (audit G18:
   * a second press used to quit with the command still running). */
  const stopShell = (): boolean => {
    quitArm = null;
    events.onStopShell?.();
    events.onToast?.(STOPPING_SHELL_HINT);
    return true;
  };

  /** Stops a local `!command` first. Else clears the draft (it stays
   * recallable with Up); on an empty composer it stops a running turn, and
   * twice on an idle one quits. */
  const ctrlC = (): boolean => {
    if (host.shellRunning?.() && events.onStopShell) return stopShell();
    if (last !== "") return justStopped(ports.now()) || clearByCtrlC();
    // Idle, or a stop already asked of a turn that has not ended yet: the
    // quit chord (a hung turn can still be left with Ctrl+C twice).
    if (host.busy()) return stopAsked ? armQuit("ctrl+c", QUIT_WINDOW_MS, QUIT_HINT) : stopByCtrlC();
    if (lateStop(ports.now())) {
      quitArm = null;
      return true;
    }
    return armQuit("ctrl+c", QUIT_WINDOW_MS, QUIT_HINT);
  };

  const clearByCtrlC = (): boolean => {
    nav.note(pastes.expand(last));
    clear();
    quitArm = null;
    return true;
  };

  /** The turn the user stopped ended a moment ago and no other key came
   * since: a Ctrl+C now is the stop pressed once more, not a wish to
   * clear what the stop put back in the composer (2026-12-30: it cleared
   * the returned message under a footer that said it was back). */
  const justStopped = (now: number): boolean => {
    const ended = host.turnEndedAt?.() ?? null;
    if (ended === null || ended < stopKeyAt || otherKeyAt >= ended) return false;
    if (now < ended || now - ended > LATE_STOP_MS) return false;
    quitArm = null;
    events.onToast?.(STOPPED_KEPT_HINT);
    return true;
  };

  const stopByCtrlC = (): boolean => {
    quitArm = null;
    // Said before the stop: a stop that is over at once (a remote turn)
    // says how it ended, and that line must be the one that stays.
    events.onToast?.(STOPPING_HINT);
    stop();
    return true;
  };

  /** Ctrl+D (classic `input.eof`): twice on an idle, empty composer quits;
   * otherwise the text input's own (delete forward). */
  const ctrlD = (): boolean => (last === "" && !host.busy() ? armQuit("ctrl+d", CTRL_D_WINDOW_MS, QUIT_HINT_CTRL_D) : false);

  const cycleMode = (): boolean => {
    events.onModeCycle(nextMode(host.mode()));
    return true;
  };

  const openEditor = (): boolean => {
    // The editor gets the pasted text, never a bare chip.
    const result = ports.externalEditor.edit(pastes.expand(last));
    if (!result.ok) {
      events.onToast?.(result.error);
      return true;
    }
    pastes.forget(last);
    chips = [];
    replace(result.text);
    return true;
  };

  const tab = (): boolean => {
    if (last === "") events.onFocusThread?.();
    return true;
  };

  /** Ctrl+Up: to the Thread's last object, draft or not (keys audit row 9). */
  const focusThread = (): boolean => {
    events.onFocusThread?.(true);
    return true;
  };

  /** Ctrl+S (audit G19, classic `stashToggle`): park a typed draft and
   * empty the line; on an empty line bring the newest parked draft back.
   * The parked text is the pasted text, never a bare chip. */
  const toggleStash = (): boolean => {
    if (last.trim() !== "") {
      stash = [...stash, pastes.expand(last)];
      clear();
      events.onToast?.(stash.length > 1 ? `${STASHED_HINT} (${stash.length} stashed)` : STASHED_HINT);
      return true;
    }
    const restored = stash.at(-1);
    stash = stash.slice(0, -1);
    if (restored !== undefined) replace(restored);
    events.onToast?.(restored === undefined ? NOTHING_STASHED_HINT : stash.length > 0 ? `${RESTORED_HINT} (${stash.length} more stashed)` : RESTORED_HINT);
    return true;
  };

  /** Ctrl+Enter (audit G20): with messages queued, the host stops the
   * turn and sends them now; with none it is a new line, as before. */
  const ctrlEnter = (): boolean => {
    if (host.queued().length === 0 || !events.onSendQueuedNow) return newline();
    events.onSendQueuedNow();
    return true;
  };

  /** Ctrl+B (keys audit row 2): while a turn runs the host is told the
   * user goes on; idle, the key is the text input's own (one character left). */
  const background = (): boolean => {
    if (!host.busy() || !events.onBackground) return false;
    events.onBackground();
    return true;
  };

  const help = (): boolean => {
    if (last !== "") return false;
    events.onHelp?.();
    return true;
  };

  // ── key tables ───────────────────────────────────────────────────────

  const consume = () => true;
  const newline = (): boolean => {
    insert("\n");
    return true;
  };

  // PgUp and PgDn have no entry in any table: the host scrolls its Thread.
  const baseKeys: KeyTable = {
    enter: submit,
    "shift+tab": cycleMode,
    tab,
    up: historyUp,
    down: () => browse(1),
    escape,
    "ctrl+c": ctrlC,
    "ctrl+d": ctrlD,
    "ctrl+r": startSearch,
    "ctrl+e": openEditor,
    "ctrl+s": toggleStash,
    "ctrl+enter": ctrlEnter,
    "ctrl+b": background,
    "ctrl+up": focusThread,
    "?": help,
  };
  for (const chord of NEWLINE_CHORDS) baseKeys[chord] = newline;
  for (const chord of GLOBAL_CHORDS) {
    baseKeys[chord] = () => {
      events.onGlobalKey?.(chord);
      return true;
    };
  }

  const popupKeys: KeyTable = {
    up: () => movePopup(-1),
    down: () => movePopup(1),
    pageup: () => jumpPopup((index) => index - POPUP_ROWS),
    pagedown: () => jumpPopup((index) => index + POPUP_ROWS),
    home: () => jumpPopup(() => 0),
    end: () => jumpPopup((_index, lastRow) => lastRow),
    tab: completeSelected,
    enter: () => (popup?.kind === "mention" ? completeSelected() : submit()),
    escape: dismissPopup,
  };

  /** Ctrl+R: the typed text is the query; only these keys act. */
  const searchKeys: KeyTable = {
    "ctrl+r": () => {
      nav.older();
      emit();
      return true;
    },
    enter: () => endSearch(true),
    escape: () => endSearch(false),
    "ctrl+g": () => endSearch(false),
    "ctrl+c": () => endSearch(false),
    up: consume,
    down: consume,
    tab: consume,
  };

  const tables = (): KeyTable[] => {
    if (nav.search()) return [searchKeys];
    return popup ? [popupKeys, baseKeys] : [baseKeys];
  };

  /** A read-only Thread: Esc goes up, the global chords pass, nothing types. */
  const readOnlyKey = (chord: string): boolean => {
    if (chord === "escape") events.onEscape?.();
    else if (GLOBAL_CHORDS.has(chord)) events.onGlobalKey?.(chord);
    return true;
  };

  /** Only presses in a row make a chord: another key between two Esc, or
   * between two Ctrl+C, disarms it. */
  const disarm = (chord: string) => {
    if (!STOP_CHORDS.has(chord)) otherKeyAt = ports.now();
    if (chord !== "escape") {
      esc = NO_CHORD;
      idleEsc = null;
    }
    if (chord !== quitArm?.chord) quitArm = null;
    // The turn ended: the next Ctrl+C stops the next turn again.
    if (!host.busy()) stopAsked = false;
  };

  const key = (event: ComposerKey): boolean => {
    const chord = chordOf(event);
    setNotice(null);
    disarm(chord);
    if (host.readOnly?.()) return readOnlyKey(chord);
    edited();
    for (const table of tables()) {
      if (Object.hasOwn(table, chord)) return (table[chord] as () => boolean)();
    }
    return false;
  };

  const paste = (text: string): boolean => {
    if (host.readOnly?.()) return true;
    edited();
    if (nav.search()) return false;
    const { textToInsert, chipId } = pastes.ingest(text.replace(/\r\n?/g, "\n"));
    if (chipId === null) return false;
    insert(textToInsert);
    return true;
  };

  const view = (): ComposerView => {
    const search = nav.search();
    return {
      readOnly: host.readOnly?.() ?? null,
      placeholder: PLACEHOLDER,
      popup,
      hint,
      search: search ? { query: search.query, match: search.match?.text ?? null } : null,
      notice,
      shell: last.startsWith("!"),
      stashed: stash.length,
    };
  };

  return {
    key,
    paste,
    keyElsewhere() {
      esc = NO_CHORD;
      idleEsc = null;
      otherKeyAt = ports.now();
    },
    edited,
    refresh,
    view,
    modeChanged(mode, previous) {
      const entered = mode === "autopilot" && previous !== undefined && previous !== "autopilot";
      setNotice(entered ? AUTOPILOT_NOTICE : null);
    },
    restore() {
      if (editor.text() !== last) editor.setText(last);
    },
    draft: () => editor.text(),
    setDraft(text) {
      pastes.forget(last);
      chips = [];
      nav.reset();
      replace(text);
      refresh();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
