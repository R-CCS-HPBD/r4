/**
 * shell2: the rewritten console shell (UI overhaul plan 2026-11-24, UI-D1),
 * behind `r4 console --shell next` / `R4_TUI_SHELL=next`. The classic shell
 * (`src/app.tsx`) is the default and is not touched.
 *
 * This is the skeleton of lane UX-S1: it boots, connects through the bridge
 * client, folds the bridge's lines with `project()` and the core reducer,
 * and draws header, Thread, live line, dock rows and footer with the core's
 * `renderLines`. No pane, no tab strip, no store of the classic shell.
 * The dock of lane UX-S3 (`state/dock.ts`) draws the Ask card and takes
 * the keys while one waits. Lane UX-S4 mounts the Tasks side region
 * (`tasks/controller.ts`): Ctrl+T, the child Thread, the verb menu and the
 * task poll. Ctrl+G is one key for both: the dock's next Ask, and the list
 * closes so its card is seen.
 *
 * Lane UX-S5 brings the Sessions inbox (`state/sessions.ts`), a page over
 * everything, and the terminal title. Lane UX-S6a brings the pages
 * (`pages/`: Library, Compute, run workflow, Settings, `/status`, `/log`),
 * drawn like the inbox, opened by their slash verbs.
 *
 * Who has the keys, first match wins: the Sessions page (Ctrl+K opens it
 * from any layer), the Tasks verb menu, the Tasks list, the Ask card, the
 * composer. Ctrl+G and Ctrl+C reach every one of them.
 */

import type { KeyEvent } from "@opentui/core";
import { useKeyboard, usePaste, useTerminalDimensions } from "@opentui/solid";
import { type Component, createComputed, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { makeCtx } from "../../../r4-console-core/src/render/index";
import { copyText } from "../lib/clipboard";
import {
  Composer,
  type ComposerEvents,
  type ComposerHost,
  type ComposerModel,
  type ComposerProps,
  type SlashPort,
  chordOf,
} from "./composer";
import { pastedText } from "./composer/composer";
import { ShellLayout } from "./layout";
import { PagesController } from "./pages";
import { type DockEnv, type DockScrollPosition, dockCap, dockPage, withDockScroll } from "./dock";
import { menuKey, openMenu } from "./menu/model";
import { menuRows, verbFooterKeys } from "./menu/render";
import type { MenuState } from "./menu/types";
import {
  type ObjectAction,
  type ObjectControllerState,
  type ObjectSelection,
  initialObjectState,
  moveObjectFocus,
  objectKey,
  objectMenu,
  resolveObjectAction,
  updateObjectSelection,
} from "./objects";
import { activeA11y } from "./settings/active";
import type { TitleWriter } from "./sessions/index";
import { DockController } from "./state/dock";
import { type KeyContext, type NavState, SHELL_KEYS, afterSubmit, applyChord, initialNav, keyId, toastAt, withNotice, withToast } from "./state/nav";
import { type SubmitOutcome, SessionRuntime } from "./state/runtime";
import { MIN_HEIGHT, MIN_WIDTH, OBJECT_SELECTION, OBJECT_THREAD_ROWS, type Screen, type ScreenInput, composeScreen, maxScroll, threadUi } from "./state/screen";
import { SWITCHING, SessionsController } from "./state/sessions";
import type { BridgePort } from "./state/wire-tap";
import { createSideController } from "./tasks/controller";
import { type VerbPort, runVerb } from "./tasks/run-verb";
import type { TasksSetting } from "./tasks/types";
import { type CommandHost, type KeyVerdict, createCommandLayer } from "./commands";
import type { HelpFocus } from "./help";
import { type ViewerController, createViewerController } from "./viewers";

export interface Shell2Props {
  /** The bridge client; null starts with no bridge (offline). */
  bridge: BridgePort | null;
  /** Ctrl+C twice, `/quit`: the host stops the bridge and restores the terminal. */
  onQuit: () => void;
  /** The runtime, once made: the host shuts it down on exit. */
  onRuntime?: (runtime: SessionRuntime) => void;
  now?: () => number;
  /** Another composer component; default: the real one (`./composer`). */
  composer?: Component<ComposerProps>;
  /** The `tasks:` setting (lane UX-S4); default `auto`. */
  tasksSetting?: TasksSetting;
  /** Poll the server-owned work (team-ups, loops, runs) this often, the
   * first time once the bridge is up; 0 or absent: no poll. */
  taskPollMs?: number;
  /** The `copy id` verb; default: the terminal clipboard (OSC 52). */
  copy?: (text: string) => void;
  /** The terminal title (lane UX-S5); the host passes one only on a TTY. */
  title?: TitleWriter;
  /** Lane UX-S6c: replace parts of the command layer's host (tests: the
   * classic loader, the overrides file; lane UX-S6a: `openPage`). */
  commandHost?: Partial<CommandHost>;
  /** The viewers (lane UX-S6b), once made: a command or a test opens one. */
  onViewers?: (viewers: ViewerController) => void;
}

/** The spinner moves this often while a turn runs; the clock ticks at 1 Hz. */
const TICK_MS = 125;
const TICKS_PER_SECOND = 8;
/** Changes of the view are drawn at most this often. */
const FRAME_MS = 16;

const OFFLINE_REFUSED = "offline: there is no bridge to send to";
const NOTHING_TO_SEND = "nothing to send";
const QUEUED_FOR_RESTART = "restarting the bridge: the message is sent when it is up";
/** A command-shaped line that reached the message path (a command's
 * follow-up): commands go through the slash port, never as prose. */
const NO_COMMANDS = "a command is not sent to the model as a message";

/** View keys that close a page of lane UX-S6a and then do their job. */
const PAGE_THROUGH: ReadonlySet<string> = new Set(["ctrl+t", "ctrl+g", "ctrl+o"]);

const QUIT_COMMANDS: ReadonlySet<string> = new Set(["/quit", "/exit"]);
/** `/name` or `/name args`: a command. A path (`/home/me/x.csv …`) is not:
 * its first word has a second slash or a dot, and it is sent as prose. */
const COMMAND_SHAPE = /^\/[A-Za-z][\w-]*(?:\s|$)/u;

const OBJECT_GLOBAL: ReadonlySet<string> = new Set(["ctrl+t", "ctrl+g", "ctrl+o"]);
const OBJECT_THREAD_KEYS: readonly string[] = ["enter open", ". actions", "tab composer", "esc composer"];

interface OpenObjectMenu {
  objectId: string;
  model: MenuState;
}

/** The sole app-owned object signal: pure controller scope plus its open menu. */
type ShellObjectState = ObjectControllerState & { menu?: OpenObjectMenu };
type ObjectOwnerAction = Extract<ObjectAction, { kind: "open_task" | "focus_ask" | "open_viewer" }>;

function isObjectOwnerAction(action: ObjectAction): action is ObjectOwnerAction {
  return action.kind === "open_task" || action.kind === "focus_ask" || action.kind === "open_viewer";
}

export function Shell2App(props: Shell2Props) {
  const now = props.now ?? Date.now;
  const dims = useTerminalDimensions();
  const [version, setVersion] = createSignal(0);
  const [clock, setClock] = createSignal(now());
  const [frame, setFrame] = createSignal(0);
  const [nav, setNav] = createSignal<NavState>(initialNav());
  const [composerRows, setComposerRows] = createSignal(1);
  const [previewScroll, setPreviewScroll] = createSignal<DockScrollPosition>();
  const [objects, setObjects] = createSignal<ShellObjectState>(initialObjectState());

  // The bridge writes many lines per chunk: one repaint per frame, not per line.
  // The dock syncs once per frame too: an Ask that arrived takes the keys,
  // one that closed gives them back. A focus change lands in the next
  // frame, never in the key press that caused it, so the composer cannot
  // receive the key that answered the card.
  let pending: ReturnType<typeof setTimeout> | null = null;
  const repaint = (): void => {
    pending ??= setTimeout(() => {
      dock.sync(runtime.view(), dockEnv());
      pending = null;
      setVersion((n) => n + 1);
    }, FRAME_MS);
  };
  const runtime = new SessionRuntime({ bridge: props.bridge, now, onChange: repaint });
  props.onRuntime?.(runtime);
  // The answer of a card: the bridge's own calls; a note is the next message.
  const dock = new DockController(
    {
      answerApproval: (id, decision) => runtime.answerApproval(id, decision),
      answerQuestion: (id, answer) => runtime.answerQuestion(id, answer),
      confirmPlan: (action, sessionId) => void runtime.confirmPlan(action, sessionId),
      submit: (text) => void runtime.submit(text),
      toast: (text) => toast(text),
    },
    repaint,
  );
  const dockFocused = (): boolean => (version(), dock.hasFocus());
  let composerModel: ComposerModel | undefined;
  /** No focus steal (plan section 2.3): an Ask that arrives while the
   * composer holds a draft stays one row until Ctrl+G. An open page (the
   * Tasks list, the Sessions inbox) counts as typing: an Ask does not take
   * the keys from it. The dock knows the Thread on screen (a child's Ask). */
  const dockEnv = (): DockEnv => {
    const taskId = sides.taskId();
    const typing = (composerModel?.draft() ?? "") !== "" || objectsActive() || sides.hasKeys() || sessions.isOpen() || commands.hasKeys() || pages.isOpen();
    return taskId === undefined ? { typing } : { typing, taskId };
  };

  const toast = (text: string): void => {
    setNav((state) => withToast(state, text, now()));
    setClock(now());
  };

  // Lane UX-S6b: the viewers wrap the Tasks region (one side column, one key layer).
  const viewers = createViewerController({ runtime, toast, width: () => dims().width, height: () => dims().height, version, spinnerFrame: frame });
  props.onViewers?.(viewers);
  const sides = viewers.wrap(createSideController({
    openView: viewers.openTask,
    runtime,
    toast,
    copy: props.copy ?? ((text) => void copyText(text)),
    width: () => dims().width,
    height: () => dims().height,
    now: clock,
    spinnerFrame: frame,
    version,
    setting: props.tasksSetting,
    asks: {
      next: () => dock.next(runtime.view()),
      open: (askId) => void dock.open(runtime.view(), askId),
      hasCard: () => dock.hasFocus(),
    },
  }));
  const sessions = new SessionsController({
    host: {
      request: (method, params, timeoutMs) => runtime.request(method, params, timeoutMs),
      sessionId: () => runtime.sessionId,
      view: () => runtime.view(),
      viewState: () => runtime.viewState(),
      busy: () => runtime.busy(),
      queued: () => runtime.queued(),
    },
    now,
    onChange: repaint,
    toast: (text) => toast(text),
    quit: () => props.onQuit(),
  });
  // Lane UX-S6a: the pages, drawn in place of the Thread like the inbox.
  const pages = new PagesController({
    host: { request: (m, p, t) => runtime.request(m, p, t), view: () => runtime.view(), bridge: () => runtime.status, exceptions: () => runtime.exceptions() },
    now,
    onChange: repaint,
    toast: (text) => toast(text),
    quit: () => props.onQuit(),
  });
  const pagesOpen = (): boolean => (version(), pages.isOpen());
  /** The Sessions inbox is a full-width page; the side column hides under it. */
  const sessionsOpen = (): boolean => (version(), sessions.isOpen());
  const placement = () => sides.frame().placement;
  /** No Tasks column while the Sessions page or a page is open. */
  const sideMode = () => (sessionsOpen() || pagesOpen() ? "none" : placement().mode);
  const composerWidth = () => (sideMode() === "none" || sideMode() === "page" ? dims().width : placement().threadWidth);

  const objectsActive = (): boolean => {
    version();
    return objects().focusId !== undefined || objects().menu !== undefined;
  };

  const objectUi = (): Pick<ScreenInput, "keys"> => {
    if (!objectsActive() || sides.hasKeys() || dock.hasFocus() || pages.isOpen()) return {};
    const menu = objects().menu;
    return { keys: menu ? verbFooterKeys(menu.model.items) : OBJECT_THREAD_KEYS };
  };

  /** Menus use the established dock-row renderer and take their rows from
   * this already-composed frame; they do not re-render the Thread. */
  const withObjectMenu = (base: Screen, width: number): Screen => {
    const menu = objects().menu;
    if (!menu || sides.hasKeys() || dock.hasFocus() || pages.isOpen()) return base;
    const rows = menuRows(menu.model, Math.max(MIN_WIDTH, width), { ascii: activeA11y().ascii });
    return {
      ...base,
      thread: base.thread.slice(0, Math.max(0, base.thread.length - rows.length)),
      dock: [...base.dock, ...rows],
    };
  };

  /** What has the keys under the help page (its first section). */
  const helpFocus = (): HelpFocus => {
    if (pages.isOpen()) return "page";
    if (sides.hasKeys()) return "tasks";
    if (dock.hasFocus()) return "ask";
    return objectsActive() ? "objects" : "composer";
  };
  // Lane UX-S6c: slash and palette over the frozen dispatcher, the setup
  // overlays, the help and command output pages, removed-key toasts. A
  // page route opens a page of lane UX-S6a.
  const commands = createCommandLayer({
    bridge: () => props.bridge,
    toast,
    quit: () => props.onQuit(),
    openTasks: () => void sides.globalKey("ctrl+t"),
    openSessions: () => sessions.open(),
    submit: (text) => submit(text),
    setDraft: (text) => composerModel?.setDraft(text),
    viewKey: (chord) => throughKey(chord),
    focus: () => helpFocus(),
    project: () => runtime.view().session.project,
    onChange: repaint,
    openPage: (page, target) => pages.openRoute(page, target),
    // `/workflow graph <id>`: the viewer is in the Tasks column, so no page covers it.
    openGraph: (id) => {
      pages.close();
      viewers.openRun(id);
    },
    ...props.commandHost,
  });

  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
    const busy = runtime.busy();
    if (busy) setFrame((n) => n + 1);
    if (ticks % TICKS_PER_SECOND === 0) sides.tick(ticks / TICKS_PER_SECOND);
    if (busy || ticks % TICKS_PER_SECOND === 0) setClock(now());
  }, TICK_MS);
  const pollMs = props.taskPollMs ?? 0;
  const poller = pollMs > 0 ? setInterval(() => void runtime.pollTasks(), pollMs) : null;
  const afterStart = (): Promise<unknown> => Promise.all([sessions.refresh(false, true), pollMs > 0 ? runtime.pollTasks() : 0]);
  onMount(() => void runtime.start().then(afterStart));
  onCleanup(() => {
    clearInterval(timer);
    if (poller) clearInterval(poller);
    if (pending) clearTimeout(pending);
  });

  const input = (): ScreenInput => {
    version();
    return {
      view: runtime.view(),
      state: runtime.viewState(),
      width: dims().width,
      height: dims().height,
      now: clock(),
      spinnerFrame: frame(),
      nav: nav(),
      composerRows: composerRows(),
      queued: runtime.queued(),
      liveTokens: runtime.liveTokens(),
      exceptions: runtime.exceptions(),
      dock: withDockScroll(dock.face(runtime.view()), previewScroll()),
      ...sides.ui(),
      objects: objects(),
      ...objectUi(),
      recent: sessions.recent(),
    };
  };
  /** Under the Sessions page and the command layer's text page: a page of
   * lane UX-S6a (across the whole width), else the Thread and Tasks. */
  const baseScreen = (frameInput: ScreenInput, width: number, toastText: string): Screen => {
    if (pagesOpen()) return pages.page(composeScreen(frameInput), width, toastText);
    return sides.screen(frameInput);
  };
  const screen = createMemo(() => {
    const frameInput = input();
    props.title?.set(sessions.title());
    const width = Math.max(MIN_WIDTH, frameInput.width);
    const toastText = toastAt(frameInput.nav, frameInput.now);
    if (!sessionsOpen()) {
      const based = baseScreen(frameInput, width, toastText);
      return commands.screen(withObjectMenu(based, composerWidth()), width, toastText);
    }
    return sessions.page(composeScreen(frameInput), width, frameInput.now, toastAt(frameInput.nav, frameInput.now));
  });

  // Object focus and disclosure never cross the real Thread boundary.
  createComputed(() => {
    version();
    const sid = runtime.sessionId;
    const taskId = sides.taskId();
    setObjects((current) => current.sid === sid && current.taskId === taskId ? current : initialObjectState(sid, taskId));
  });

  /** Key handling reads the selection of the actual base Screen on screen. */
  const currentObjectSelection = (): ObjectSelection => {
    const current = screen();
    const based = current[OBJECT_SELECTION];
    if (based && based.state === objects() && based.detail === nav().detail) return based;
    // Reconcile the latest signal against the cached full rows. Several keys
    // can arrive inside one paint, and a menu or expansion may crop the head.
    return updateObjectSelection(objects(), {
      screen: { thread: current[OBJECT_THREAD_ROWS] ?? current.thread },
      view: runtime.view(),
      taskId: sides.taskId(),
      detail: nav().detail,
    });
  };

  const objectVerbPort: VerbPort = {
    request: (method, params) => runtime.request(method, { ...params }),
    toast,
    copy: props.copy ?? ((text) => void copyText(text)),
    enter: (taskId) => sides.openTask(runtime.sessionId, taskId),
    view: (view, taskId) => viewers.openTask(view, taskId),
  };

  const leaveObjectForOwner = (selection: ObjectSelection): void => {
    setObjects({ ...selection.state, focusId: undefined, menu: undefined });
  };

  const runObjectOwner = (action: ObjectOwnerAction, selection: ObjectSelection): void => {
    leaveObjectForOwner(selection);
    switch (action.kind) {
      case "open_task":
        sides.openTask(action.sid, action.taskId);
        return;
      case "focus_ask":
        if (action.sid === runtime.sessionId && dock.open(runtime.view(), action.askId)) return;
        toast("that Ask is no longer open in this session");
        return;
      case "open_viewer":
        viewers.open(action.target);
        return;
    }
  };

  const runObjectAction = (action: ObjectAction, selection: ObjectSelection): void => {
    if (isObjectOwnerAction(action)) return runObjectOwner(action, selection);
    switch (action.kind) {
      case "run_verb":
        setObjects({ ...objects(), menu: undefined });
        runVerb(action.command, objectVerbPort);
        return;
      case "turn_verb":
        setObjects({ ...objects(), menu: undefined });
        toast(`turn ${action.verb} is not available here; use copy id`);
        return;
      case "unavailable":
        toast(action.verb ? `${action.verb}: ${action.reason}` : action.reason);
        return;
    }
  };

  const openObjectMenu = (selection: ObjectSelection, objectId: string): void => {
    const items = objectMenu(selection, objectId).filter((item) => item.available);
    const model = openMenu(objectId, items);
    if (!model) {
      toast("no supported actions for this object");
      return;
    }
    setObjects({ ...selection.state, menu: { objectId, model } });
  };

  const objectMenuChord = (chord: string, menu: OpenObjectMenu): void => {
    const result = menuKey(menu.model, chord);
    setObjects({ ...objects(), menu: result.menu ? { ...menu, model: result.menu } : undefined });
    if (result.run === undefined) return;
    const selection = currentObjectSelection();
    runObjectAction(resolveObjectAction(selection, result.run, menu.objectId), selection);
  };

  const focusThread = (): void => {
    const selection = moveObjectFocus(currentObjectSelection(), "last");
    setObjects(selection.state);
  };

  const objectGlobalKeyboard = (key: KeyEvent, chord: string): boolean => {
    if (chord === "ctrl+c") {
      composerModel?.key(key);
      return true;
    }
    if (OBJECT_GLOBAL.has(chord)) {
      viewKey(chord);
      return true;
    }
    return chord === "left" && sides.escape();
  };

  const objectSelectionKeyboard = (selection: ObjectSelection, chord: string): void => {
    const result = objectKey(selection, chord, Math.max(1, screen().thread.length - 1));
    if (!result.used) return;
    if (result.menuObjectId) {
      openObjectMenu(result.selection, result.menuObjectId);
      return;
    }
    setObjects(result.selection.state);
    if (result.action) runObjectAction(result.action, result.selection);
  };

  /** Thread-object keys run after the established pages, Tasks, viewers and
   * Ask card. Their global chords still win; other keys never reach text input. */
  const objectKeyboard = (key: KeyEvent): void => {
    const chord = chordOf(key);
    if (objectGlobalKeyboard(key, chord)) return;
    const menu = objects().menu;
    if (menu) return objectMenuChord(chord, menu);
    objectSelectionKeyboard(currentObjectSelection(), chord);
  };

  /** A view key by name: from the keyboard, or handed over by the composer. */
  const viewKey = (chord: string): void => {
    // Ctrl+P and F1 (lane UX-S6c), then Ctrl+T and Ctrl+G (the dock's next Ask, through the Tasks region).
    if (commands.globalKey(chord)) return;
    if (sides.globalKey(chord)) return;
    const ctx: KeyContext = {
      now: now(),
      bridgeDown: runtime.status === "down",
      page: Math.max(1, screen().thread.length - 1),
      maxScroll: chord === "pageup" ? maxScroll(input()) : 0,
    };
    const result = applyChord(nav(), chord, ctx);
    setNav(result.nav);
    setClock(ctx.now);
    if (result.effect === "restart") void runtime.restart();
  };

  /** Page only the focused card's evidence, using the same Thread width and cap as its frame. */
  const pageDock = (chord: string): boolean => {
    const frameInput = input();
    const current = screen();
    const ui = threadUi(frameInput);
    const fixed = current.header.length + current.live.length + current.composer.length + current.footer.length;
    const ctx = makeCtx(frameInput.view, Math.max(MIN_WIDTH, composerWidth()), ui);
    const room = dockCap(ui.height ?? MIN_HEIGHT, fixed);
    const next = dockPage(dock.face(frameInput.view), ctx, room, previewScroll(), chord);
    if (!next) return false;
    setPreviewScroll(next);
    return true;
  };

  /** A key while the card has the keys (the composer is not focused). PgUp
   * and PgDn page its evidence; answers stay the card's own one decision.
   * The rest goes to the composer or the shell as before. */
  const dockKeyboard = (key: KeyEvent): boolean => {
    const chord = chordOf(key);
    if (pageDock(chord)) return true;
    if (dock.key(runtime.view(), chord)) return true;
    const shellChord = keyId(key);
    if (!SHELL_KEYS.has(shellChord)) return composerModel?.key(key) ?? false;
    viewKey(shellChord);
    return true;
  };

  /** A key while the Tasks list or its verb menu has the keys. Ctrl+C is
   * the composer's on every page (clear, twice quits); the rest is the
   * list's, Ctrl+G included (`sides.key` sends it to the dock). */
  const sideKeyboard = (key: KeyEvent): void => {
    const chord = chordOf(key);
    if (chord === "ctrl+c") composerModel?.key(key);
    else sides.key(chord);
  };

  /** One key on the Sessions page, or Ctrl+K that opens it. Ctrl+G stays
   * global (plan 2.7): with an Ask open here the page closes and the dock
   * shows its card; with none, the toast says so on the page. Ctrl+C is
   * the page's own (clear its text, twice quits). */
  const sessionsChord = (chord: string): void => {
    if (!sessions.isOpen()) return sessions.open();
    if (chord !== "ctrl+g") return void sessions.key(chord);
    if (dock.face(runtime.view()).mode !== "none") {
      sessions.close();
      repaint();
    }
    viewKey(chord);
  };

  /** Ctrl+K and every key of the open inbox are the shell's: the composer
   * (a later listener) never sees them. */
  const sessionsKey = (key: KeyEvent): boolean => {
    const chord = chordOf(key);
    if (!sessions.isOpen() && chord !== "ctrl+k") return false;
    key.preventDefault();
    key.stopPropagation();
    sessionsChord(chord);
    return true;
  };

  /** A key while a page of lane UX-S6a has the keys. Ctrl+T, Ctrl+G and
   * Ctrl+O stay global (plan 2.7): the page closes and the key does its
   * job (Tasks, the dock's next Ask, the folds). Ctrl+C is the page's own
   * (clear its filter, twice quits). */
  const pagesChord = (chord: string): void => {
    if (!PAGE_THROUGH.has(chord)) return void pages.key(chord);
    pages.close();
    viewKey(chord);
  };

  /** A view key the help or output page hands on as it closes: a page of
   * lane UX-S6a under it closes too for Ctrl+T, Ctrl+G and Ctrl+O, or the
   * key would act under it unseen. */
  const throughKey = (chord: string): void => {
    if (PAGE_THROUGH.has(chord)) pages.close();
    viewKey(chord);
  };

  /** A page of lane UX-S6a or a viewer of lane UX-S6b has the keys: their
   * own F5 (refresh) and typing must not become a removed-key toast or a
   * saved chord of the command layer. */
  const ownKeysOpen = (): boolean => pages.isOpen() || (sides.hasKeys() && viewers.state() !== null);
  const globalOnly = (key: KeyEvent): KeyVerdict => (commands.globalKey(chordOf(key)) ? "used" : "none");

  // Global handlers run before the focused renderable, so a key taken here
  // is not typed too. The order (first match wins) is the README's "Who has
  // the keys": the command layer's overlay or text page (lane UX-S6c), the
  // Sessions page (and Ctrl+K from anywhere), a page (lane UX-S6a), the
  // Tasks verb menu, the Tasks list or a viewer (lanes UX-S4, UX-S6b), the
  // card, the composer.
  /** Lane UX-S6c, first while the Sessions page is closed: a setup overlay
   * keeps every key (Ctrl+K too), the help or output page closes on Ctrl+K
   * and Ctrl+C and lets them through, Ctrl+P and F1 reach every layer, a
   * removed key toasts (not over a page or a viewer: their F5 is theirs).
   * True: the key was the layer's; a used key reaches no later listener. */
  const commandKey = (key: KeyEvent): boolean => {
    if (sessions.isOpen()) return false;
    const verdict = !commands.hasKeys() && ownKeysOpen() ? globalOnly(key) : commands.keyboard(key);
    if (verdict === "used") {
      key.preventDefault();
      key.stopPropagation();
    }
    return verdict !== "none";
  };

  const afterSideKeyboard = (key: KeyEvent): boolean => {
    if (dock.hasFocus()) {
      if (dockKeyboard(key)) key.preventDefault();
      return true;
    }
    if (objectsActive()) {
      key.preventDefault();
      key.stopPropagation();
      objectKeyboard(key);
      return true;
    }
    if (chordOf(key) === "left" && sides.taskId() !== undefined && sides.escape()) {
      key.preventDefault();
      key.stopPropagation();
      return true;
    }
    return false;
  };

  useKeyboard((key) => {
    // Keys consumed by a page, Sessions, Tasks or a card never reach the
    // composer model, but they still dismiss its persistent mode notice.
    if (nav().notice !== "") setNav((state) => withNotice(state, null));
    if (commandKey(key)) return;
    if (sessionsKey(key)) return;
    if (pages.isOpen()) {
      key.preventDefault();
      key.stopPropagation();
      pagesChord(chordOf(key));
      return;
    }
    if (sides.hasKeys()) {
      key.preventDefault();
      sideKeyboard(key);
      return;
    }
    if (afterSideKeyboard(key)) return;
    const chord = keyId(key);
    if (SHELL_KEYS.has(chord)) viewKey(chord);
  });
  // A paste while a card has the keys is the card's note, not a draft.
  // A page, Tasks list or focused Thread object takes no paste at all.
  usePaste((event) => {
    if (sessions.isOpen() || pages.isOpen() || sides.hasKeys()) event.preventDefault();
    else if (dock.paste(pastedText(event))) event.preventDefault();
    else if (objectsActive()) event.preventDefault();
  });

  const refuse = (why: string): boolean => {
    toast(why);
    return false;
  };

  const afterOutcome = (outcome: SubmitOutcome, wasDown: boolean): boolean => {
    if (outcome === "refused") return refuse(runtime.status === "offline" ? OFFLINE_REFUSED : NOTHING_TO_SEND);
    setNav(afterSubmit);
    if (wasDown) toast(QUEUED_FOR_RESTART);
    return true;
  };

  /** Enter in the composer; the answer tells it whether to empty its
   * draft. The runtime decides "send or queue": a turn may have ended
   * since the composer read `busy`. */
  const submit = (text: string): boolean => {
    const line = text.trim();
    if (QUIT_COMMANDS.has(line)) {
      props.onQuit();
      return true;
    }
    // A command is never sent to the model as prose.
    if (COMMAND_SHAPE.test(line)) return refuse(NO_COMMANDS);
    // The queue belongs to the session it was typed in: none goes out mid-switch.
    if (sessions.switching()) return refuse(SWITCHING);
    const wasDown = runtime.status === "down";
    return afterOutcome(runtime.submit(text), wasDown);
  };

  // Each read tracks `version`, so a composer that reads them in a
  // reactive scope sees the runtime change.
  const host: ComposerHost = {
    busy: () => (version(), runtime.busy()),
    queued: () => (version(), runtime.queued()),
    mode: () => (version(), runtime.view().session.mode),
    sessionId: () => (version(), runtime.sessionId),
    readOnly: () => (version(), sides.readOnly()),
  };
  const events: ComposerEvents = {
    onSend: submit,
    onQueue: submit,
    onTakeBack: () => runtime.takeBack(),
    onStop: () => {
      if (runtime.stop()) toast("stopping the turn");
    },
    onModeCycle: (next) => {
      if (sessions.switching()) return refuse(SWITCHING);
      const owner = runtime.sessionId;
      if (runtime.status !== "up" || owner === "") return refuse(`mode unchanged: bridge is ${runtime.status}`);
      // The owner snapshot is the only mode change. This mutation is not a
      // turn: it neither takes the turn lock nor releases queued messages.
      void runtime.request("set_interaction_mode", { mode: next }, 0).catch((error: unknown) => {
        if (runtime.sessionId !== owner) return;
        const detail = error instanceof Error ? error.message : String(error);
        toast(`mode unchanged — switch to ${next} failed: ${detail}`);
      });
    },
    onShell: () => toast("shell commands are not in this preview yet (lane UX-S6c)"),
    onNotice: (notice) => setNav((state) => withNotice(state, notice)),
    onFocusThread: focusThread,
    onEnterEmpty: () => viewKey("return"),
    onHelp: () => viewKey("f1"),
    onToast: toast,
    onQuit: () => props.onQuit(),
    onGlobalKey: viewKey,
    onEscape: () => void sides.escape(),
  };

  // Slash commands: the command layer's port (lane UX-S6c, `commands/`).
  const slash: SlashPort = commands.port;

  const ComposerComponent = props.composer ?? Composer;
  return (
    <>
      <ShellLayout
        screen={screen()}
        width={dims().width}
        height={dims().height}
        side={sides.frame().panel}
        sideMode={sideMode()}
        sideWidth={placement().sideWidth}
        onComposerRows={(rows) => setComposerRows(Math.max(1, rows))}
        composer={
          <ComposerComponent
            host={host}
            events={events}
            ports={{ slash }}
            focused={!objectsActive() && !dockFocused() && !sides.hasKeys() && !sessionsOpen() && !pagesOpen() && !commands.hasKeys()}
            width={composerWidth()}
            showQueued={false}
            onModel={(model) => (composerModel = model)}
          />
        }
      />
      <commands.Overlays />
    </>
  );
}
