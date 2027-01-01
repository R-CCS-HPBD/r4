/**
 * The seam of `@r4/console-ui` (console overhaul plan 2026-11-24, lane
 * UX-W1): every type the modules share, the constants, and the few helpers
 * every module may use (implemented here, not by a worker task).
 *
 * The package renders the view contract (`contracts/view/v1`, folded by the
 * core reducer) in a browser. It derives no text of its own where the core
 * has a builder: thread rows come from `renderLines`, task rows from
 * `taskRow`, the attention label from `attentionLabel`, Ask options from
 * `askOptions`, the composer placeholder from `PLACEHOLDER`.
 *
 * Modules (each pure, or a React component over one pure module):
 *
 *   transport/routes.ts       Command → HTTP request; the SSE URL; SSE data → ops
 *   transport/sse.ts          Transport over EventSource + fetch POST (web, `r4 web`)
 *   transport/post-message.ts Transport over a postMessage channel (VS Code webview)
 *   model/store.ts            ops → ConsoleState; resync on a gap; the external store
 *   model/rows.ts             core Row[] → RowView[] (class names, safe links)
 *   model/ask-card.ts         the Ask card's key reducer and its Command
 *   model/composer.ts         the composer's key reducer: send, queue, take back, history
 *   model/sessions.ts         the session list: Needs you / Working / Recent
 *   model/tasks.ts            the Task tree as list items; its key reducer
 *   components/*.tsx          one thin React component per model
 *   tokens.ts                 core Style / state → CSS class and `--r4-*` variable
 *
 * Words. A KEY is one browser key press as `KeyPress` (the `key` of a
 * KeyboardEvent and its modifiers). An EFFECT is what a key asks the mount
 * to do; reducers never call a transport themselves.
 */

import type { AskKind, VerbId, ViewState } from "./core";

// ── Transport ───────────────────────────────────────────────────────────────

/** What a client asks the owner of the session to do. The contract is read
 * side only (plan section 3.3): every command goes through the transport's
 * command path, never through a view op. */
export type Command =
  /** Send a message. While a turn runs the owner queues it. `taskId`: send to
   * that Task (a steerable child) instead of the session. */
  | { kind: "turn.send"; sid: string; text: string; taskId?: string }
  /** Stop the running turn of the session (Esc Esc). */
  | { kind: "turn.stop"; sid: string }
  /** Answer an open Ask with an option, a note, or both (a question may be
   * answered by `note` alone). `askKind` lets a transport pick its route. */
  | { kind: "ask.answer"; sid: string; askId: string; askKind: AskKind; optionId?: string; note?: string }
  /** Reject an approval, or dismiss a question or a plan gate. */
  | { kind: "ask.reject"; sid: string; askId: string; askKind: AskKind }
  /** A verb of the Task's menu (`stop`, `pause`, `resume`, `retry`, ...). */
  | { kind: "task.verb"; sid: string; taskId: string; verb: VerbId }
  /** Ask the owner for a `session.snapshot` (after a gap in seq). Over SSE
   * this reopens the stream without a resume id (no POST). */
  | { kind: "session.resync"; sid: string }
  /** Archive the session after the bridge acknowledges the request. */
  | { kind: "session.archive"; sid: string }
  /** Start (or wake) the session's venue. A hosted session made by
   * `session.create` runs nothing until this; `r4 web` answers it at once. */
  | { kind: "venue.start"; sid: string }
  /** Pause the session's venue without ending the session. */
  | { kind: "venue.pause"; sid: string }
  /** Resume the session's paused venue. */
  | { kind: "venue.resume"; sid: string }
  /** Start a new session; `title` goes out as the route's `name`. */
  | { kind: "session.create"; project?: string; title?: string };

export type CommandKind = Command["kind"];

/** The outcome of a command. A transport never rejects its promise: a
 * network error, an HTTP error, a timeout and a closed transport are all
 * `{ ok: false }`. */
export type CommandResult =
  | { ok: true; data?: unknown }
  | {
      ok: false;
      /** Short and readable: `HTTP 403`, the server's own `error` or
       * `detail` string, `timeout`, `transport closed`, a network message. */
      error: string;
      /** The HTTP status, when there was a response. */
      status?: number;
    };

/** The state of one session's op stream. */
export type StreamStatus = "connecting" | "open" | "retrying" | "closed";

/** Where a subscription delivers. Callbacks run only until the
 * subscription is cancelled. */
export interface StreamHandlers {
  /** Ops as they came off the wire, in order. Not validated here: the core
   * reducer ignores what it cannot use. Never called with an empty list. */
  ops(ops: unknown[]): void;
  status(status: StreamStatus): void;
  /** The stream starts over: the next `session.snapshot` must apply
   * whatever its seq (the core's `expectSnapshot`). Called on the server's
   * `event: reset` and before a resync reconnect. */
  reset?(): void;
}

/** Cancels a subscription. Calling it twice is harmless. */
export type Unsubscribe = () => void;

/** The one seam between the console UI and whoever owns the session: the
 * local bridge through a VS Code host (postMessage), the gateway or
 * `r4 web` (SSE for ops, POST for commands; plan UI-D5). */
export interface Transport {
  /**
   * Open the op stream of session `sid`.
   *
   * `afterSeq`: the seq of the last op the client applied; the stream
   * resumes after it. Absent or 0: the stream starts with a snapshot.
   * One subscription per sid: subscribing again to the same sid cancels the
   * earlier subscription first (its handlers get nothing more).
   */
  subscribe(sid: string, handlers: StreamHandlers, afterSeq?: number): Unsubscribe;
  /** Send one command; see `CommandResult`. */
  send(command: Command): Promise<CommandResult>;
  /** Cancel every subscription and settle every pending command with
   * `{ ok: false, error: CLOSED }`. Later calls of `send` resolve the same
   * way at once; later `subscribe` calls deliver nothing. */
  close(): void;
}

/** `error` of a command sent on, or pending at, a closed transport. */
export const CLOSED = "transport closed";
/** `error` of a postMessage command with no answer in time. */
export const TIMEOUT = "timeout";

// ── HTTP (SSE + POST) ───────────────────────────────────────────────────────

/** One request of the command path. `body` is JSON-encoded by the sender. */
export interface HttpRequest {
  method: "POST";
  /** `base` + path; ids are `encodeURIComponent`-ed. */
  url: string;
  body: Record<string, unknown>;
}

/** The part of the DOM `EventSource` the SSE transport uses. */
export interface EventSourceLike {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown; lastEventId?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  /** 0 connecting, 1 open, 2 closed (the DOM values). */
  readonly readyState: number;
  close(): void;
  /** Named events (`reset`, `end`; contracts/web/v1). Optional so a bare
   * double still works; without it those events go unheard. */
  addEventListener?(type: string, listener: (event: { data: unknown }) => void): void;
}

export type EventSourceFactory = (url: string) => EventSourceLike;

/** The part of the DOM `Response` the SSE transport reads. */
export interface ResponseLike {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; credentials: "same-origin" },
) => Promise<ResponseLike>;

export interface SseOptions {
  /** The routes' prefix: `/gw/companion` for the gateway and for `r4 web`
   * alike (`base` of contracts/web/v1/routes.json). Trailing slashes are
   * dropped. */
  base: string;
  eventSource: EventSourceFactory;
  fetch: FetchLike;
  /** Sent with every POST, after `content-type`; e.g. `X-Project-ID`. */
  headers?: Readonly<Record<string, string>>;
}

// ── postMessage ─────────────────────────────────────────────────────────────

/** Both ends of a webview channel: `post` sends to the host, `listen`
 * receives what the host posts (the `data` of a window message event). */
export interface MessageChannelLike {
  post(message: unknown): void;
  listen(handler: (data: unknown) => void): () => void;
}

export interface PostMessageOptions {
  /** Milliseconds a command waits for its result. Default 30 000. */
  timeoutMs?: number;
}

/** Host → webview. */
export type HostMessage =
  | { type: "r4.view.ops"; sid: string; ops: unknown[] }
  | { type: "r4.view.status"; sid: string; status: StreamStatus }
  | { type: "r4.command.result"; id: string; result: CommandResult };

/** Webview → host. */
export type WebviewMessage =
  | { type: "r4.view.subscribe"; sid: string; afterSeq: number }
  | { type: "r4.view.unsubscribe"; sid: string }
  | { type: "r4.command"; id: string; command: Command };

export const DEFAULT_TIMEOUT_MS = 30_000;

// ── Store ───────────────────────────────────────────────────────────────────

/** What the console holds: the folded view and the state of each stream. */
export interface ConsoleState {
  view: ViewState;
  /** sid → the status its stream last reported. */
  streams: Readonly<Record<string, StreamStatus>>;
}

/** The store the React mount reads with `useSyncExternalStore`. */
export interface ConsoleStore {
  getState(): ConsoleState;
  /** `listener` runs after every change of `getState()` (never when the
   * state object stayed the same). Returns the cancel function. */
  subscribe(listener: () => void): () => void;
  /** Follow session `sid` (idempotent while it is followed). */
  open(sid: string): void;
  /** Stop following `sid`. Its folded rows stay in the state. */
  close(sid: string): void;
  send(command: Command): Promise<CommandResult>;
  /** Close every stream; the store stops changing. */
  dispose(): void;
}

// ── Keys ────────────────────────────────────────────────────────────────────

/** One key press. `key` is `KeyboardEvent.key`: `Enter`, `Escape`,
 * `ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, `Tab`, `Backspace`,
 * `Home`, `End`, or the character typed (`1`, `y`, `é`). */
export interface KeyPress {
  key: string;
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  meta?: boolean;
}

/** The KeyPress of a DOM keyboard event (only the fields a reducer reads). */
export function keyOf(event: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey">): KeyPress {
  return { key: event.key, shift: event.shiftKey, ctrl: event.ctrlKey, alt: event.altKey, meta: event.metaKey };
}

/** True for a key with Ctrl, Alt or Meta: a chord the shell keeps (the
 * reducers below never use one, and return `used: false`). */
export function isChord(press: KeyPress): boolean {
  return press.ctrl === true || press.alt === true || press.meta === true;
}

/** True while the key belongs to an IME composition (Japanese, Chinese,
 * Korean input): its Enter commits the composition and its Escape cancels
 * it, so no reducer may see it. `keyCode` 229 is what some browsers send
 * for the first key of a composition without setting `isComposing`. */
export function isComposing(event: { isComposing?: boolean; keyCode?: number }): boolean {
  return event.isComposing === true || event.keyCode === 229;
}

/** True when Enter or Space reached a container from a `<button>` inside
 * it: the button's own click handles that key, so the container must
 * neither act on it nor `preventDefault` it. */
export function isButtonActivation(event: { key: string; target: unknown; currentTarget: unknown }): boolean {
  if (event.key !== "Enter" && event.key !== " ") return false;
  if (event.target === event.currentTarget || !(event.target instanceof Element)) return false;
  return event.target.closest("button") !== null;
}

// ── Rows (model/rows.ts) ────────────────────────────────────────────────────

export interface SpanView {
  /** `s<index>`. */
  key: string;
  text: string;
  /** `styleClass(span.style)`; "" for a span without a style. */
  className: string;
  /** Set only on a `link` span whose href `safeHref` accepts. */
  href?: string;
}

export interface RowView {
  /** `r<index>`: the row's index in the input. */
  key: string;
  /** `r4-row r4-region-<region>`, then ` r4-expandable` when the row is
   * expandable, then ` r4-focused` when its id is the focus id. */
  className: string;
  /** The row's `id` (block, fold or footer id), when it has one. */
  id?: string;
  expandable: boolean;
  focused: boolean;
  /** The code language of a code row. */
  lang?: string;
  spans: SpanView[];
  /** The spans' text joined, NOT trimmed. */
  text: string;
}

// ── Ask card (model/ask-card.ts) ────────────────────────────────────────────

/** `choose`: the numbered options. `note`: a text field under the options
 * (a note for the option `pending`; without `pending` a free answer, or,
 * for an Ask with options, a note whose answer is not marked yet). `confirm`: refuse or dismiss, asked once (Escape never
 * rejects by itself). */
export type AskStage = "choose" | "note" | "confirm";

/** No option has been chosen yet. NaN also makes the core's `askOptions`
 * renderer leave every option unselected instead of clamping to option 0. */
export const NO_SELECTION = Number.NaN;

/** The card's own state; plain data, never mutated. */
export interface AskCardState {
  /** The Ask this state belongs to. A state of another Ask is reset by
   * `askCardFor`. */
  askId: string;
  stage: AskStage;
  /** Index from 0 of the marked option: the one Enter sends; `NO_SELECTION`
   * until the user marks one. */
  selected: number;
  /** `note` stage: the id of the option the note goes with. */
  pending?: string;
  /** Text of the note field. */
  note: string;
  /** A key before this time (epoch milliseconds) is not an answer: the
   * card appeared ASK_GUARD_MS earlier, or a burst of keys that began
   * inside the guard is still going on. */
  guardUntil: number;
  /** One line the card shows after a key that did not answer. */
  hint?: string;
}

/** What a card key asks for. */
export type AskEffect =
  | { kind: "answer"; askId: string; optionId?: string; note?: string }
  | { kind: "reject"; askId: string };

export interface AskKeyResult {
  state: AskCardState;
  /** True: the card used the key (the mount calls `preventDefault`). */
  used: boolean;
  effect?: AskEffect;
}

export const NOTE_MAX = 200;
/** A key this soon after the card appeared was meant for something else. */
export const ASK_GUARD_MS = 600;
/** Keys closer together than this are one burst of typing. */
export const ASK_BURST_MS = 300;
export const CONFIRM_REJECT = "Refuse this request? The assistant is told that you said no.";
export const CONFIRM_DISMISS = "Dismiss this question? It is closed without an answer.";
export const ASK_GUARD_HINT = "That key came just as this card appeared, so it was not taken as an answer. Press it again to answer.";
export const ASK_NOTE_HINT = "Type in the text field. Enter sends, Esc goes back.";
/** Enter in stage `choose` while no option is marked. */
export const ASK_UNMARKED_HINT = "No answer is marked yet. Press a number, or ↑ ↓ and then Enter.";
/** Enter in stage `note` of an Ask with options while no option is marked. */
export const ASK_NOTE_UNMARKED_HINT = "Mark the answer this note goes with first: ↑ ↓ on a choice, or click one.";
export const ASK_NOTE_KEYS = "Enter sends · ↑ ↓ on a choice changes the answer · Esc back to the choices";
/** The keys of stage `note` of an Ask with options while no option is marked: Enter sends nothing yet. */
export const ASK_NOTE_UNMARKED_KEYS = "↑ ↓ on a choice marks the answer, then Enter sends · Esc back to the choices";

// ── Composer (model/composer.ts) ────────────────────────────────────────────

export interface ComposerState {
  /** The text in the input. */
  text: string;
  /** Messages queued behind the running turn, oldest first. */
  queued: readonly string[];
  /** Sent messages, oldest first, at most HISTORY_MAX. */
  history: readonly string[];
  /** Index into `history` while browsing it with Up and Down; absent
   * when not browsing. */
  browsing?: number;
  /** The text the user had typed before browsing began. */
  draft: string;
}

export type ComposerEffect =
  /** Send now (no turn runs). */
  | { kind: "send"; text: string }
  /** A turn runs: the text was added to `queued` (shown dim, not sent). */
  | { kind: "queued"; text: string }
  /** Esc Esc: stop the running turn. */
  | { kind: "stop" }
  /** The text was exactly `/name`, a command of `env.commands`: the mount
   * runs it. Nothing is sent to the model. */
  | { kind: "command"; name: string }
  /** The text was one `/word` that is no command: nothing is sent and the
   * text stays in the input (`typed` is that text). */
  | { kind: "no-command"; typed: string };

export interface ComposerEnv {
  /** A turn of the session on screen runs. */
  running: boolean;
  /** Milliseconds since the previous Escape that reached the composer, or
   * undefined when there was none. */
  sinceEscapeMs?: number;
  /** The mount's commands, by name without the slash, lower case
   * (`["help", "new"]`). Absent: the mount has none and every text is a
   * message. */
  commands?: readonly string[];
}

export interface ComposerKeyResult {
  state: ComposerState;
  /** True: the composer handled the key and the mount must
   * `preventDefault` (the browser must not insert or move anything). */
  used: boolean;
  effect?: ComposerEffect;
}

export const HISTORY_MAX = 100;
/** Two Escapes closer than this stop the turn. Long enough for a
 * deliberate second press: after the first one the composer says
 * ESC_AGAIN_HINT for this long (UX review 2026-12-30, web-next-persona-09). */
export const ESC_ESC_MS = 2000;
export const ESC_AGAIN_HINT = "Press Esc again to stop the answer.";
/** The line under the input: how a message is sent. */
export const COMPOSER_HINT = "Enter sends · Shift+Enter new line";
export const COMPOSER_HINT_RUNNING = "Enter queues behind this answer · Shift+Enter new line · Esc Esc stops";
/** The same line while the input holds one `/word` (the mount has
 * commands): Enter then sends nothing, and the line says so (decision D2:
 * a hint such as "Enter sends" must be true). */
export const COMPOSER_HINT_COMMAND = "Enter runs this command · it is not sent to the assistant";
export const COMPOSER_HINT_NO_COMMAND = "This is not a command: Enter sends nothing · add words to send it as a message";
/** What Enter (and the button beside the input) does with the text in
 * the input now (model/composer.ts `composerIntent`). */
export type ComposerIntent =
  /** The input is blank: nothing. */
  | "none"
  | "send"
  | "queue"
  /** One `/word` that is a command of the mount: it runs. */
  | "command"
  /** One `/word` that is no command: nothing is sent or run. */
  | "no-command";
/** The heading of the queued messages. */
export const QUEUED_TITLE = "Queued · sent when this answer ends";

// ── Sessions (model/sessions.ts) ────────────────────────────────────────────

export type SessionGroupId = "needs" | "working" | "recent";

export const SESSION_GROUP_TITLES: Readonly<Record<SessionGroupId, string>> = {
  needs: "Needs you",
  working: "Working",
  recent: "Recent",
};

export interface SessionRow {
  sid: string;
  /** The session's title, or `New conversation` when it has none. */
  title: string;
  project: string;
  group: SessionGroupId;
  running: number;
  needsYou: number;
  /** `attentionLabel({ running, needsYou }, "")`: "" when both are 0. */
  counts: string;
  /** The prompt of the session's oldest open Ask; absent when none. */
  question?: string;
  /** The newest time seen in the session (epoch ms), 0 when none. */
  lastAt: number;
  /** This is the session on screen. */
  current: boolean;
}

export interface SessionGroup {
  id: SessionGroupId;
  title: string;
  rows: SessionRow[];
}

export interface SessionListOptions {
  /** The session on screen. */
  currentSid?: string;
  /** Case-insensitive; matches title, project or question. "" or blanks: all. */
  filter?: string;
}

// ── Tasks (model/tasks.ts) ──────────────────────────────────────────────────

export type TaskListItem =
  | {
      kind: "section";
      /** `section:<needs|running|done>`. */
      key: string;
      /** The core's section line, e.g. ` NEEDS YOU (1)`. */
      text: string;
    }
  | {
      kind: "row";
      /** `ask:<sid>:<askId>` for a Needs you row, else `task:<sid>:<taskId>`. */
      key: string;
      sid: string;
      /** The Task's id; absent for an Ask of the session itself. */
      taskId?: string;
      /** Set on a Needs you row. */
      askId?: string;
      depth: number;
      /** The core's `taskRow` text for this row, focus bar included. */
      text: string;
      /** The row is the one at the cursor. */
      focused: boolean;
      /** A Needs you row, or a row that waits for the user. */
      needsYou: boolean;
    };

export interface TaskListState {
  /** Index into the ROW items (sections not counted); -1: no row. */
  cursor: number;
  filter: string;
}

export type TaskListEffect =
  /** Show the Thread of this Task (Enter or ArrowRight on a task row). */
  | { kind: "enter"; sid: string; taskId: string }
  /** Open the Ask's card (Enter or a digit on a Needs you row: the card,
   * not the list, answers an Ask). */
  | { kind: "ask"; sid: string; askId: string }
  /** Escape, or ArrowLeft: leave the list. */
  | { kind: "close" };

export interface TaskKeyResult {
  state: TaskListState;
  used: boolean;
  effect?: TaskListEffect;
}

/** What `taskListItems` passes to the core's `taskSections` and `taskRow`. */
export interface TaskItemsOptions {
  /** The clock (epoch ms). */
  now: number;
  /** The session on screen: its rows come first and read `this session`. */
  focusSid?: string;
  /** The filter text (case-insensitive). */
  filter?: string;
  /** Index into the row items of the focused row; -1 or absent: none. */
  cursor?: number;
  ascii?: boolean;
  reducedMotion?: boolean;
  spinnerFrame?: number;
  utcOffsetMin?: number;
}

// ── Session list keys (model/sessions.ts) ───────────────────────────────────

export interface SessionKeyResult {
  /** Index into the flat list of rows (groups in order); -1: none. */
  cursor: number;
  used: boolean;
  /** Enter on a row: the sid to open. */
  open?: string;
}
