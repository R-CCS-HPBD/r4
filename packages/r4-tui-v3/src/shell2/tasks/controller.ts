/**
 * The Tasks side region in the running app (lane UX-S4, the mount): one
 * signal of `SideState`, the frame of each paint, and the effects of its
 * keys on the runtime. The app owns the keyboard routing and the layout;
 * every decision is in the pure modules (`side.ts`, `side-screen.ts`).
 */

import { type Accessor, createComputed, createMemo, createSignal } from "solid-js";
import type { ViewState, SessionView } from "../../../../r4-console-core/src/view/index";
import { tableGet } from "../../../../r4-console-core/src/view/state";
import { activeGlyphOptions } from "../settings/active";
import type { Screen, ScreenInput } from "../state/screen";
import { sidePlacement } from "./placement";
import { KEY } from "../keys-vocab";
import { runVerb } from "./run-verb";
import { runTeamVerb } from "./team-verbs";
import {
  type SideAction,
  type SideFrame,
  type SideResult,
  type SideState,
  askReply,
  blurSide,
  enterSide,
  focusSide,
  initialSide,
  leaveChild,
  nextAskSide,
  openSide,
  pollFocus,
  selectTask,
  sideFrame,
  sideHasKeys,
  sideHeight,
  sideKey,
  sideShown,
} from "./side";
import { cursorIndex, rowCan } from "./list-state";
import { shellScreen, sideKeys } from "./side-screen";
import { currentTaskId, gotoAsk, readOnlyLabel, reconcilePath } from "./thread-nav";
import type { TaskScope } from "./scope";
import type { VerbView } from "../menu/types";
import type { TasksSetting } from "./types";

/** What the controller needs of the session runtime (`state/runtime.ts`). */
export interface SideRuntime {
  readonly sessionId: string;
  view(): SessionView;
  viewState(): ViewState;
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  answerApproval(id: string, decision: "once" | "always" | "reject"): void;
  answerQuestion(id: string, answer: string | null): void;
  inspectAgent(taskId: string): boolean;
  /** One task poll now (after a verb changed a team-up or a loop). */
  pollTasks?(): Promise<number>;
  /** The session's project and the known project of each Task (2026-12-25,
   * WJ-13); absent: the list is not scoped. */
  taskScope?(): TaskScope;
  /** The poll asks which Tasks to read first (2026-12-25, WJ-22). */
  setPollFocus?(focus: () => readonly string[]): void;
}

/** The dock of lane UX-S3, when the app mounts one: it owns the card of an
 * Ask, so Ctrl+G and a Needs you row open the card through it. */
export interface SideAsks {
  /** Ctrl+G: the oldest Ask of the session, the next, then the composer.
   * False: no Ask of the session is open. */
  next(): boolean;
  /** Open the card of the Ask `askId`; with `grant` (the id of a standing
   * grant) on the question that asks for that grant once more. */
  open(askId: string, grant?: string): void;
  /** A card has the keys (under the list, while the list is open). */
  hasCard(): boolean;
}

export interface SideHost {
  runtime: SideRuntime;
  toast(text: string): void;
  copy(text: string): void;
  width: Accessor<number>;
  height: Accessor<number>;
  now: Accessor<number>;
  spinnerFrame: Accessor<number>;
  /** Changes with the runtime's view. */
  version: Accessor<number>;
  setting?: TasksSetting;
  /** Absent: `ThreadUi.answering` names the open card (the core draws it). */
  asks?: SideAsks;
  /** The viewers of lane UX-S6b (`../viewers/controller.ts` `openTask`): a
   * verb that has a viewer opens it; false and the verb keeps its meaning. */
  openView?: (view: VerbView, taskId: string) => boolean;
  /** Minutes east of UTC for `sleeping until hh:mm`; absent: UTC. */
  utcOffsetMin?: Accessor<number>;
  /** The detail viewer of a Task (`../viewers/controller.ts` `openDetail`,
   * 2026-12-24): a team-up, a role, a loop, an iteration, a plan run. False
   * or absent: Enter shows the Task's Thread. */
  openDetail?: (taskId: string) => boolean;
  /** Switch the console to another session (the Sessions switch path):
   * `talk` on a role opens the role's own session (2026-12-24, TEAM-8). */
  openSession?: (sessionId: string) => void;
}

export const ANSWER_IN_CARD = "answer it in its card (^G)";
/** Ctrl+G when no Ask of any session is open. In the classic shell the key
 * put a cursor on the messages: the toast says how that is done here
 * (2026-12-25, keys audit C8). */
export const NO_ASK_WAITING = "no Ask is waiting; for a message: tab on an empty line, then .";
/** The composer row of a steerable child: a message typed here would reach
 * the parent session's turn, not the child, so the row takes none.
 * 2026-12-24 (audit D13): it said "steering is not in this preview", a note
 * to developers; it now says what the user can do. */
export const STEER_NOT_WIRED = `read-only here: steer it from its menu (stop, pause) · ${KEY.back}`;
/** A child agent's own log is read this often while its Thread is on screen. */
export const AGENT_POLL_SECONDS = 2;

export interface SideController {
  side: Accessor<SideState>;
  frame: Accessor<SideFrame>;
  /** The list or its menu has the keys. */
  hasKeys(): boolean;
  /** A key while `hasKeys()`. */
  key(chord: string): void;
  /** The list stays drawn without the keys (Tab, `/`, a click on the
   * Thread): the composer has them. Lane L4 2026-12-04, plan P2. */
  blur(): void;
  /** The list drawn without the keys takes them back; false when it is not open. */
  focus(): boolean;
  /** The list is open (drawn, with or without the keys). */
  isOpen(): boolean;
  /** Ctrl+T, Ctrl+G from the composer; false for a chord that is not ours. */
  globalKey(chord: string): boolean;
  /** Esc that no composer layer used; false when the session's own Thread is on screen. */
  escape(): boolean;
  /** A Thread object's open_task: the existing enterSide + apply route. */
  openTask(sid: string, taskId: string): void;
  /** Open the list with the cursor on Task `taskId` of the session on
   * screen (2026-12-24, TEAM-11: for `/teamup status <id>`, `/loops detail
   * <id>` and the like; ids from `taskIds` of the core). False, and the
   * list as it was, when the session has no such Task. */
  selectTask(taskId: string): boolean;
  /** `ThreadUi.taskId`: the child Thread on screen. */
  taskId(): string | undefined;
  readOnly(): string | null;
  /** The screen input's side fields: `taskId`, `answering`, `keys`. */
  ui(): Pick<ScreenInput, "taskId" | "answering" | "keys">;
  screen(base: ScreenInput): Screen;
  /** Once a second: read a child agent's log while it is on screen. */
  tick(seconds: number): void;
}

export function createSideController(host: SideHost): SideController {
  const [side, setSide] = createSignal<SideState>(initialSide(host.setting));
  const rt = host.runtime;
  const place = () => ({ state: rt.viewState(), sid: rt.sessionId, scope: rt.taskScope?.() });
  const path = () => reconcilePath(side().path, rt.view());
  // A rebuild that cut the path is kept: Esc then leaves what is on screen,
  // and a Task that comes back does not reopen a Thread the user left.
  createComputed(() => {
    host.version();
    const now = side();
    const kept = reconcilePath(now.path, rt.view());
    if (kept !== now.path) setSide({ ...now, path: kept });
  });

  const frame = createMemo(() => {
    host.version();
    const now = side();
    const mode = sidePlacement(host.width(), now.setting, sideShown(now, host.width())).mode;
    const menuRows = now.menu ? now.menu.items.length + 1 : 0;
    const height = sideHeight(mode, host.height(), menuRows);
    const clock = { now: host.now(), utcOffsetMin: host.utcOffsetMin?.() };
    return sideFrame(now, { ...place(), width: host.width(), height, ...clock, spinnerFrame: host.spinnerFrame(), ...activeGlyphOptions() });
  });

  rt.setPollFocus?.(() => pollFocus(side(), frame(), rt.viewState()));

  const answer = (askId: string, optionId: string): void => {
    const reply = askReply(askId, optionId);
    if (!reply) return host.toast(ANSWER_IN_CARD);
    if (reply.kind === "approval") rt.answerApproval(reply.id, reply.decision);
    else rt.answerQuestion(reply.id, reply.answer);
  };

  /** A card the list asked for (`answering`) opens in the dock, when there
   * is one: the dock alone says which card has the keys. */
  const apply = (result: SideResult): void => {
    const card = host.asks ? result.side.answering : undefined;
    setSide(card === undefined ? result.side : { ...result.side, answering: undefined, granting: undefined });
    if (card !== undefined) host.asks?.open(card, result.side.granting);
    if (result.action) act(result.action);
  };

  const closeList = (): void => void setSide((now) => ({ ...now, open: false, menu: null, menuTask: null }));
  /** Ctrl+G through the dock. From the composer or a card: the dock's next
   * Ask (oldest, next, back to the composer). From the list: the list and
   * its menu close so the card is seen, the card that had the keys under
   * the list, else the oldest Ask's. No Ask here: a toast names the session
   * that has one. */
  const nextAsk = (asks: SideAsks): void => {
    const fromList = sideHasKeys(side());
    if ((fromList && asks.hasCard()) || asks.next()) return fromList ? closeList() : undefined;
    const target = gotoAsk(rt.viewState(), undefined, rt.sessionId);
    host.toast(target.kind === "elsewhere" ? target.toast : NO_ASK_WAITING);
  };
  const ctrlG = (): void => (host.asks ? nextAsk(host.asks) : apply(nextAskSide(side(), rt.viewState(), rt.sessionId)));

  const port = {
    request: (method: string, params: Readonly<Record<string, string>>) => rt.request(method, { ...params }),
    toast: host.toast,
    copy: host.copy,
    enter: (taskId: string) => apply(enterSide(side(), place(), rt.sessionId, taskId)),
    ...(host.openView ? { view: host.openView } : {}),
  };

  const teamPort = {
    request: port.request,
    toast: host.toast,
    refresh: () => void rt.pollTasks?.().catch(() => undefined),
    ...(host.openSession ? { openSession: host.openSession } : {}),
  };

  const ACTIONS: Readonly<Record<SideAction["kind"], (action: SideAction) => void>> = {
    toast: (action) => host.toast((action as Extract<SideAction, { kind: "toast" }>).text),
    answer: (action) => {
      const { askId, optionId } = action as Extract<SideAction, { kind: "answer" }>;
      answer(askId, optionId);
    },
    // 2026-12-24 (audit TEAM-10): a team-up's, a loop's and a plan run's
    // RPC says what the server answered (`team-verbs.ts`); the rest is `runVerb`.
    run: (action) => {
      const { command } = action as Extract<SideAction, { kind: "run" }>;
      if (!runTeamVerb(command, teamPort)) runVerb(command, port);
    },
    detail: (action) => {
      const { taskId } = action as Extract<SideAction, { kind: "detail" }>;
      if (host.openDetail?.(taskId) !== true) apply(enterSide(side(), place(), rt.sessionId, taskId));
    },
  };
  const act = (action: SideAction): void => ACTIONS[action.kind](action);

  const GLOBAL: Readonly<Record<string, () => void>> = {
    "ctrl+t": () => setSide(openSide),
    "ctrl+g": ctrlG,
  };

  const taskId = () => currentTaskId(path());

  return {
    side,
    frame,
    hasKeys: () => sideHasKeys(side()),
    blur: () => setSide(blurSide(side(), host.width())),
    focus: () => {
      const now = side();
      setSide(focusSide(now));
      return now.open;
    },
    isOpen: () => side().open,
    key: (chord) => {
      if (chord === "ctrl+g") return ctrlG();
      if (chord === "tab") return void setSide(blurSide(side(), host.width()));
      const shown = frame();
      const ctx = { ...place(), rows: shown.rows, page: Math.max(1, shown.panel.length - 2) };
      apply(sideKey({ ...side(), start: shown.start }, chord, ctx));
    },
    globalKey: (chord) => {
      const run = Object.hasOwn(GLOBAL, chord) ? GLOBAL[chord] : undefined;
      run?.();
      return run !== undefined;
    },
    escape: () => {
      const up = leaveChild(side());
      if (up) setSide(up);
      return up !== undefined;
    },
    openTask: (sid, id) => apply(enterSide(side(), place(), sid, id)),
    selectTask: (id) => {
      const next = selectTask(side(), place(), id);
      if (next) setSide(next);
      return next !== undefined;
    },
    taskId,
    readOnly: () => readOnlyLabel(rt.view(), path()) ?? (taskId() === undefined ? null : STEER_NOT_WIRED),
    ui: () => {
      const id = taskId();
      const { answering } = side();
      const shown = frame();
      const keys = sideKeys(side(), shown.placement.mode, shown.rows.length > 0, rowCan(shown.rows[cursorIndex(side().list, shown.rows)]));
      return { ...(id ? { taskId: id } : {}), ...(answering ? { answering } : {}), ...(keys ? { keys } : {}) };
    },
    screen: (base) => shellScreen(base, side(), frame()),
    tick: (seconds) => {
      const id = taskId();
      if (id === undefined || seconds % AGENT_POLL_SECONDS !== 0) return;
      if (tableGet(rt.view().tasks, id)?.kind === "agent") rt.inspectAgent(id);
    },
  };
}
