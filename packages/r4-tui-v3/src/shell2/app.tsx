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
import { useKeyboard, usePaste, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { type Component, createComputed, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { makeCtx } from "../../../r4-console-core/src/render/index";
import { attention } from "../../../r4-console-core/src/tasks/index";
import { turnsOf } from "../../../r4-console-core/src/view/index";
import { copyText } from "../lib/clipboard";
import { shouldSignalCompletion, restoreTitle, signalCompletion } from "../lib/completion-attention";
import { formatShellForAgent, formatShellPreview, maskShellResult, maskShellText, runLocalShell, shellEcho } from "../lib/local-shell";
import { type SelectionRenderer, copiedToast, copySelection, wireSelectionCopy } from "../lib/selection-copy";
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
import { KEY } from "./keys-vocab";
import { ShellLayout } from "./layout";
import { PagesController } from "./pages";
import { paneChrome } from "./pane";
import { type DockEnv, type DockScrollPosition, dockCap, dockPage, withDockScroll } from "./dock";
import { menuKey, openMenu } from "./menu/model";
import { menuRows, verbFooterKeys } from "./menu/render";
import type { MenuState } from "./menu/types";
import {
  type ObjectAction,
  type ObjectControllerState,
  type ObjectSelection,
  discloseRow,
  initialObjectState,
  moveObjectFocus,
  objectKey,
  objectMenu,
  resolveObjectAction,
  updateObjectSelection,
} from "./objects";
import { activeA11y, activeGlyphOptions } from "./settings/active";
import type { TitleWriter } from "./sessions/index";
import { DockController } from "./state/dock";
import {
  EMPTY_DRAFT_KEYS,
  type KeyContext,
  NEEDS_MAX_SCROLL,
  type NavState,
  SHELL_KEYS,
  WHEEL_ROWS,
  afterKey,
  afterSubmit,
  applyChord,
  initialNav,
  keyId,
  scrollBy,
  toastAt,
  withNotice,
  withToast,
} from "./state/nav";
import { type SubmitOutcome, SessionRuntime } from "./state/runtime";
import {
  MIN_HEIGHT,
  MIN_WIDTH,
  OBJECT_SELECTION,
  OBJECT_THREAD_ROWS,
  type Screen,
  type ScreenInput,
  composeScreen,
  localOffsetMin,
  maxScroll,
  resetStatusline,
  threadUi,
} from "./state/screen";
import { SWITCHING, SessionsController } from "./state/sessions";
import type { BridgePort } from "./state/wire-tap";
import { asideCols, asideRows, pageAside } from "./tasks/aside";
import { createSideController } from "./tasks/controller";
import { createRegionFocus } from "./tasks/region";
import { type VerbPort, runVerb } from "./tasks/run-verb";
import { PAGE_BELOW, type SideMode, type TasksSetting } from "./tasks/types";
import type { Row } from "../../../r4-console-core/src/render/index";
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
  /** Minutes east of UTC for every clock on screen; default: this host's
   * time zone (`localOffsetMin`). A test passes 0 to be the same anywhere. */
  tzOffsetMin?: number;
  /** The renderer's mouse and selection (Ctrl+Alt+M, the drag copy, Ctrl+Y);
   * default: the renderer this app is mounted in. A test passes a fake. */
  renderer?: FrameRenderer;
  /** The completion bell and title after a long turn (plan P11); default:
   * `lib/completion-attention.ts`, gated by the `/settings bell` switch. */
  completion?: CompletionPort;
  /** `!cmd` (plan C10); default: `lib/local-shell.ts` `runLocalShell`. */
  runShell?: (command: string) => Promise<ShellRun>;
}

/** What the app reads and sets of the renderer (`CliRenderer`). */
export interface FrameRenderer extends SelectionRenderer {
  useMouse: boolean;
  requestRender(): void;
}

export interface CompletionPort {
  /** The `/settings bell` switch (the classic workspace's, read lazily). */
  enabled(): boolean;
  signal(): void;
  restore(): void;
}

type ShellRun = Awaited<ReturnType<typeof runLocalShell>>;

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
const NOTHING_TO_UNDO = "nothing to undo: no prompt in this session";

/** View keys that close a page of lane UX-S6a and then do their job. */
const PAGE_THROUGH: ReadonlySet<string> = new Set(["ctrl+t", "ctrl+g", "ctrl+o"]);

const QUIT_COMMANDS: ReadonlySet<string> = new Set(["/quit", "/exit"]);
/** `/name` or `/name args`: a command. A path (`/home/me/x.csv …`) is not:
 * its first word has a second slash or a dot, and it is sent as prose. */
const COMMAND_SHAPE = /^\/[A-Za-z][\w-]*(?:\s|$)/u;

const OBJECT_GLOBAL: ReadonlySet<string> = new Set(["ctrl+t", "ctrl+g", "ctrl+o"]);
/** Three keys, then the help key (`keys-vocab.ts`): Tab goes back to the
 * composer too and is on the help page. */
const OBJECT_THREAD_KEYS: readonly string[] = [KEY.open, KEY.actions, KEY.toComposer];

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

/** The `/settings bell` switch lives in the classic workspace (the frozen
 * command writes it): read once the module is loaded, on by default. */
let bellSwitch: () => boolean = () => true;
function loadBellSwitch(): void {
  void import("../stores")
    .then((stores) => {
      bellSwitch = () => stores.workspace.completionBellEnabled;
    })
    .catch(() => undefined);
}

const DEFAULT_COMPLETION: CompletionPort = { enabled: () => bellSwitch(), signal: signalCompletion, restore: restoreTitle };

/** Busy → idle after a long turn rings the bell and sets the title
 * (classic `makeCompletionWatcher`, on the app's own clock). */
export function completionWatcher(port: CompletionPort, now: () => number): (busy: boolean) => void {
  let started: number | null = null;
  return (busy) => {
    if (busy) {
      if (started === null) port.restore();
      started ??= now();
      return;
    }
    if (started === null) return;
    const elapsed = now() - started;
    started = null;
    if (shouldSignalCompletion(elapsed, port.enabled())) port.signal();
  };
}

/** The view key a wheel notch over a region is. */
const WHEEL_CHORD: Readonly<Record<string, string>> = { up: "up", down: "down" };

/** The printable character a key types, else undefined (a chord, a named key). */
function typedKey(key: KeyEvent): string | undefined {
  if (key.ctrl || key.meta) return undefined;
  const text = key.sequence ?? "";
  return text.length === 1 && text >= " " && text !== "\u007f" ? text : undefined;
}

/** `!cmd` that could not be relayed: its first output line, as a toast. */
function shellToast(result: ShellRun): string {
  const lines = formatShellPreview(result).split("\n");
  return lines.slice(0, 2).join(" · ");
}

export function Shell2App(props: Shell2Props) {
  const now = props.now ?? Date.now;
  const dims = useTerminalDimensions();
  const renderer: FrameRenderer = props.renderer ?? (useRenderer() as unknown as FrameRenderer);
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
      // Gap C5 (INT W2): the rewind card cuts the session, the prompt comes back.
      rewindTo: (turnId) => runtime.rewindTo(turnId),
      setDraft: (text) => composerModel?.setDraft(text),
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
    const typing = (composerModel?.draft() ?? "") !== "" || objectsActive() || sideHasKeys() || sessions.isOpen() || commands.hasKeys() || pageHasKeys();
    return taskId === undefined ? { typing } : { typing, taskId };
  };

  const toast = (text: string): void => {
    setNav((state) => withToast(state, text, now()));
    setClock(now());
  };
  /** The user's clock: a wire time is never shown as the UTC it came in. */
  const tzOffsetMin = (): number => props.tzOffsetMin ?? localOffsetMin(now());

  // Lane UX-S6b: the viewers wrap the Tasks region (one side column, one key layer).
  const viewers = createViewerController({ runtime, toast, width: () => dims().width, height: () => dims().height, version, spinnerFrame: frame });
  props.onViewers?.(viewers);
  const tasksList = createSideController({
    openView: viewers.openTask,
    runtime,
    toast,
    copy: props.copy ?? ((text) => void copyText(text)),
    width: () => dims().width,
    height: () => dims().height,
    now: clock,
    utcOffsetMin: tzOffsetMin,
    spinnerFrame: frame,
    version,
    setting: props.tasksSetting,
    asks: {
      next: () => dock.next(runtime.view()),
      open: (askId) => void dock.open(runtime.view(), askId),
      hasCard: () => dock.hasFocus(),
    },
  });
  const sides = viewers.wrap(tasksList);
  /** A Compute job row's Enter (INT W6): the page closes, the viewer opens
   * in the side column. */
  const openTaskView = (verb: string, taskId: string): boolean => {
    pages.close();
    return viewers.openTask(verb, taskId);
  };
  const sessions = new SessionsController({
    host: {
      request: (method, params, timeoutMs) => runtime.request(method, params, timeoutMs),
      sessionId: () => runtime.sessionId,
      view: () => runtime.view(),
      viewState: () => runtime.viewState(),
      busy: () => runtime.busy(),
      queued: () => runtime.queued(),
      exceptions: () => runtime.exceptions(),
    },
    now,
    onChange: repaint,
    toast: (text) => toast(text),
    quit: () => props.onQuit(),
    tzOffsetMin,
  });
  // Lane UX-S6a: the pages, drawn in place of the Thread like the inbox.
  const pages = new PagesController({
    host: {
      request: (m, p, t) => runtime.request(m, p, t),
      view: () => runtime.view(),
      bridge: () => runtime.status,
      exceptions: () => runtime.exceptions(),
      attention: () => attention(runtime.viewState()),
      // INT W6: `/log` notices (P10), the Settings Console rows (O5), a
      // Compute job row's Enter (O1, PG1).
      notices: () => nav().history,
      runCommand: (line) => void commands.port.dispatch(line),
      openTaskView: (verb, taskId) => void openTaskView(verb, taskId),
    },
    now,
    tzOffsetMin,
    onChange: repaint,
    toast: (text) => toast(text),
    quit: () => props.onQuit(),
  });
  const pagesOpen = (): boolean => (version(), pages.isOpen());
  /** The Sessions inbox is a full-width page; the side column hides under it. */
  const sessionsOpen = (): boolean => (version(), sessions.isOpen());
  /** Lane L4 2026-12-04 (plan P1): the open page is drawn beside the chat. */
  const asideOpen = (): boolean => (version(), pageAside(pages.top(), dims().width));
  // Who has the keys between the side column and the composer (plan P2).
  const region = createRegionFocus({
    width: () => dims().width,
    list: tasksList,
    viewerOpen: () => viewers.state() !== null,
    viewerTarget: () => viewers.state()?.target,
    pageAside: asideOpen,
    closePage: () => pages.close(),
  });
  /** A page has the keys: a full-width one always, one beside the chat while focused. */
  const pageHasKeys = (): boolean => region.pageKeys(pagesOpen());
  /** The Tasks list or the viewer has the keys. */
  const sideHasKeys = (): boolean => (version(), region.sideKeys());
  const placement = () => sides.frame().placement;
  /** The command layer's text page is open; the layer is made further down. */
  let commandPage: () => boolean = () => false;
  /** The side column: a page beside the chat, else the Tasks region (none
   * under the Sessions page or a full-width page). */
  const sideColumn = (): { mode: SideMode; width: number } => {
    // The help and command output page is drawn across the whole width
    // (QA 2026-12-14: the Tasks dock covered the end of its lines).
    if (sessionsOpen() || commandPage()) return { mode: "none", width: 0 };
    if (asideOpen()) return { mode: "drawer", width: asideCols(dims().width) };
    if (pagesOpen()) return { mode: "none", width: 0 };
    return { mode: placement().mode, width: placement().sideWidth };
  };
  const sideMode = () => sideColumn().mode;
  const composerWidth = () => (sideMode() === "none" || sideMode() === "page" ? dims().width : dims().width - sideColumn().width);

  const objectsActive = (): boolean => {
    version();
    return objects().focusId !== undefined || objects().menu !== undefined;
  };

  const objectUi = (): Pick<ScreenInput, "keys"> => {
    if (!objectsActive() || sideHasKeys() || dock.hasFocus() || pageHasKeys()) return {};
    const menu = objects().menu;
    return { keys: menu ? verbFooterKeys(menu.model.items) : OBJECT_THREAD_KEYS };
  };

  /** Menus use the established dock-row renderer and take their rows from
   * this already-composed frame; they do not re-render the Thread. */
  const withObjectMenu = (base: Screen, width: number): Screen => {
    const menu = objects().menu;
    if (!menu || sideHasKeys() || dock.hasFocus() || pageHasKeys()) return base;
    const rows = menuRows(menu.model, Math.max(MIN_WIDTH, width), { ascii: activeA11y().ascii });
    return {
      ...base,
      thread: base.thread.slice(0, Math.max(0, base.thread.length - rows.length)),
      dock: [...base.dock, ...rows],
    };
  };

  /** What has the keys under the help page (its first section). */
  const helpFocus = (): HelpFocus => {
    if (pageHasKeys()) return "page";
    if (sideHasKeys()) return "tasks";
    if (dock.hasFocus()) return "ask";
    return objectsActive() ? "objects" : "composer";
  };
  /** `/undo` (INT W1, gap C5): the last prompt is cut from the session and
   * comes back to the composer. */
  const undoLast = (): void => {
    runtime.undoLast().then(
      (text) => (text === undefined ? toast(NOTHING_TO_UNDO) : composerModel?.setDraft(text)),
      (error: unknown) => toast(`✗ undo failed: ${error instanceof Error ? error.message : String(error)}`),
    );
  };
  /** A Thread turn's `edit` and `retry` (INT W5): rewind to that prompt;
   * edit puts it in the composer, retry sends it again. */
  const turnVerb = (turnId: string, verb: "retry" | "edit" | "details"): void => {
    if (verb === "details") return toast("turn details: open the turn's blocks with Enter");
    runtime.rewindTo(turnId).then(
      (text) => (verb === "edit" ? composerModel?.setDraft(text) : void submit(text)),
      (error: unknown) => toast(`✗ ${verb} failed: ${error instanceof Error ? error.message : String(error)}`),
    );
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
    relay: (text) => submit(text, true),
    setDraft: (text) => composerModel?.setDraft(text),
    viewKey: (chord) => throughKey(chord),
    focus: () => helpFocus(),
    project: () => runtime.view().session.project,
    chrome: () => paneChrome(runtime.view(), { attention: attention(runtime.viewState()), exceptions: runtime.exceptions(), glyphs: activeGlyphOptions() }),
    onChange: repaint,
    openPage: (page, target) => {
      region.pageOpened();
      return pages.openRoute(page, target);
    },
    // `/workflow graph <id>`: the viewer is in the Tasks column, so no page covers it.
    openGraph: (id) => {
      pages.close();
      viewers.openRun(id);
    },
    // INT W1–W4 (gaps C4, C5, S13): shell2's own session verbs, not the classic tabs.
    undo: () => undoLast(),
    rewind: () => void dock.openRewind(runtime.view()),
    resume: (id) => void sessions.resume(id),
    newSession: () => void sessions.startNew(),
    ...props.commandHost,
  });
  commandPage = () => (version(), commands.pageOpen());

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
    // The `/statusline` timer is module-wide; it ends with the console (F10).
    resetStatusline();
  });

  // Plan P11: a long turn that ends rings the bell and marks the title.
  if (props.completion === undefined) loadBellSwitch();
  const watchBusy = completionWatcher(props.completion ?? DEFAULT_COMPLETION, now);
  createComputed(() => {
    version();
    watchBusy(runtime.busy());
  });

  /** The footer key of a region drawn without the keys (`tab tasks`,
   * `tab pane`), while the composer has them and no card does. */
  const regionUi = (): Pick<ScreenInput, "keys"> => {
    const hint = region.hint();
    return hint === undefined || dock.hasFocus() || sideHasKeys() || pageHasKeys() ? {} : { keys: [hint] };
  };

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
      ...regionUi(),
      objects: objects(),
      ...objectUi(),
      recent: sessions.recent(),
      tzOffsetMin: tzOffsetMin(),
    };
  };
  /** The frame a full-width pane replaces (`pane.ts`): one composer row,
   * because the pane's own prompt row stands in the composer's place
   * whatever the height of the draft behind it. */
  const paneBase = (frameInput: ScreenInput): Screen => composeScreen({ ...frameInput, composerRows: 1 });
  /** Under the Sessions page and the command layer's text page: a page of
   * lane UX-S6a (across the whole width), else the Thread and Tasks. The
   * text page is a pane too: while it is open the frame under it has one
   * composer row, or its prompt row would not stand on the footer over a
   * multi-row draft (review 2026-12-04). */
  const baseScreen = (frameInput: ScreenInput, width: number, toastText: string): Screen => {
    if (asideOpen()) return asideScreen(frameInput, width, toastText);
    if (pagesOpen()) return pages.page(paneBase(frameInput), width, toastText);
    return sides.screen(commands.pageOpen() ? { ...frameInput, composerRows: 1 } : frameInput);
  };
  /** Lane L4 2026-12-04 (plan P1): a page beside the chat. The Thread, its
   * live line, its dock and the composer at the Thread's width; header and
   * footer across the terminal; the page's keys in the footer while it has
   * them. The page itself is the side column (`asideColumn`). */
  const asideScreen = (frameInput: ScreenInput, width: number, toastText: string): Screen => {
    const thread = composeScreen({ ...frameInput, width: width - asideCols(width) });
    const full = composeScreen(frameInput);
    const footer = pageHasKeys() ? pages.page(paneBase(frameInput), width, toastText).footer : full.footer;
    return { ...thread, header: full.header, footer };
  };
  /** The page beside the chat as the side column's rows: drawn by its own
   * controller at the column's width, one row shorter than the frame (the
   * column runs from below the header to above the footer). */
  const asideColumn = createMemo((): Row[] => {
    const frameInput = input();
    if (!asideOpen()) return [];
    const cols = asideCols(Math.max(MIN_WIDTH, frameInput.width));
    const pane = pages.page(paneBase({ ...frameInput, height: frameInput.height - 1 }), cols - 1, toastAt(frameInput.nav, frameInput.now));
    return asideRows(pane, Math.max(1, frameInput.height - 2), activeA11y().ascii);
  });
  /** A setup overlay (`/connect`, `/source`, the palette) over an empty
   * Thread (review F2): the idle welcome is not drawn under it, so no
   * half-covered logo or words show beside the centred overlay. */
  const behindOverlay = (base: Screen): Screen => {
    if (!commands.hasKeys() || commands.pageOpen() || turnsOf(runtime.view()).length > 0) return base;
    return { ...base, thread: base.thread.map((row): Row => ({ ...row, spans: [] })) };
  };
  const screen = createMemo(() => {
    const frameInput = input();
    props.title?.set(sessions.title());
    const width = Math.max(MIN_WIDTH, frameInput.width);
    const toastText = toastAt(frameInput.nav, frameInput.now);
    if (!sessionsOpen()) {
      const based = behindOverlay(baseScreen(frameInput, width, toastText));
      return commands.screen(withObjectMenu(based, composerWidth()), width, toastText);
    }
    return sessions.page(paneBase(frameInput), width, frameInput.now, toastAt(frameInput.nav, frameInput.now));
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
        turnVerb(action.turnId, action.verb);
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
      maxScroll: NEEDS_MAX_SCROLL.has(chord) ? maxScroll(input()) : 0,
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
    else if (chord === "tab") region.blur();
    else if (!slashToComposer(chord)) sides.key(chord);
  };

  /** `/` on the Tasks list with an empty filter (plan P3): the keys go to
   * the composer with the draft `/`, so a command runs while the list stays
   * on screen. The list's own filter never starts with `/`. */
  const slashToComposer = (chord: string): boolean => {
    const side = tasksList.side();
    if (chord !== "/" || !tasksList.hasKeys() || side.menu !== null || side.list.filter !== "") return false;
    region.blur();
    composerModel?.setDraft("/");
    return true;
  };

  /** A key while a page has the keys: Tab on a page beside the chat gives
   * them to the composer (the page stays), the rest is the page's. */
  const pageKeyboard = (key: KeyEvent): void => {
    key.preventDefault();
    key.stopPropagation();
    const chord = chordOf(key);
    if (chord === "tab" && region.blur()) return;
    if (pageToComposer(key, chord)) return;
    pagesChord(chord);
  };

  /** Below the aside width a page covers the chat (review R4): Tab, or a
   * key that types on a read-only document, closes it and gives the
   * composer the keys and the typed key, as the Tasks page and the output
   * page do (S15). A form keeps Tab (its next field). */
  const pageToComposer = (key: KeyEvent, chord: string): boolean => {
    const top = pages.top();
    if (top === undefined || asideOpen()) return false;
    if (chord === "tab") return top.kind !== "form" && closePage();
    const typed = typedKey(key);
    if (typed === undefined || top.kind !== "doc" || top.page === "definition") return false;
    closePage();
    composerModel?.setDraft(`${composerModel.draft()}${typed}`);
    return true;
  };
  const closePage = (): boolean => {
    pages.close();
    return true;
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
  const ownKeysOpen = (): boolean => pageHasKeys() || (sideHasKeys() && viewers.state() !== null);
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

  /** The copy of a drag or of Ctrl+Y: the clipboard, then the toast. */
  const copySelected = (text: string): void => {
    (props.copy ?? ((value: string) => void copyText(value)))(text);
    toast(copiedToast(text));
  };
  onMount(() => onCleanup(wireSelectionCopy(renderer, copySelected)));

  /** Ctrl+Alt+M (plan P9): the mouse off gives the terminal its own
   * selection back; on again gives the wheel, clicks and the drag copy. */
  const toggleMouse = (): boolean => {
    renderer.useMouse = !renderer.useMouse;
    toast(renderer.useMouse ? "mouse on: wheel, click and drag copy" : "mouse off: the terminal selects text");
    return true;
  };

  /** Keys of the whole frame, on every layer: the mouse switch, the copy of
   * the selection on screen (only when there is one), the full repaint. */
  const FRAME_KEYS: Readonly<Record<string, () => boolean>> = {
    "ctrl+alt+m": toggleMouse,
    "ctrl+y": () => copySelection(renderer, copySelected),
    "ctrl+l": () => {
      renderer.requestRender();
      return true;
    },
  };
  const frameKey = (key: KeyEvent): boolean => {
    const chord = chordOf(key);
    const run = Object.hasOwn(FRAME_KEYS, chord) ? FRAME_KEYS[chord] : undefined;
    if (!run?.()) return false;
    key.preventDefault();
    key.stopPropagation();
    return true;
  };

  /** Home and End move the Thread while the draft is empty (plan P8); with
   * text they are the composer's. PgUp, PgDn, Ctrl+Home, Ctrl+End always. */
  const threadKey = (key: KeyEvent): void => {
    const chord = keyId(key);
    if (SHELL_KEYS.has(chord)) return viewKey(chord);
    if (EMPTY_DRAFT_KEYS.has(chord) && (composerModel?.draft() ?? "") === "") viewKey(chord);
  };

  /** The layers below the command layer and the Sessions page. */
  const lowerKeyboard = (key: KeyEvent): void => {
    if (pageHasKeys()) return pageKeyboard(key);
    if (sideHasKeys()) {
      key.preventDefault();
      return sideKeyboard(key);
    }
    if (afterSideKeyboard(key)) return;
    threadKey(key);
  };

  useKeyboard((key) => {
    // Keys consumed by a page, Sessions, Tasks or a card never reach the
    // composer model, but they still dismiss its persistent mode notice,
    // and an error toast that waited for a key (plan S16).
    if (nav().notice !== "") setNav((state) => withNotice(state, null));
    setNav(afterKey);
    if (frameKey(key) || commandKey(key) || sessionsKey(key)) return;
    lowerKeyboard(key);
  });
  // A paste while a card has the keys is the card's note, not a draft.
  // A page, Tasks list or focused Thread object takes no paste at all.
  usePaste((event) => {
    if (sessions.isOpen() || pageHasKeys() || sideHasKeys()) event.preventDefault();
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

  /** `!cmd` (plan C10), as the classic shell: the command runs in the
   * user's shell; its echo and its result are masked (a key on the line is
   * never shown or relayed); the result is the next message, so the agent
   * answers it and the Thread shows it. Stopped, or nowhere to send it: a
   * toast of its first lines. */
  const runShellLine = async (command: string): Promise<void> => {
    toast(`running ${shellEcho(command).split("\n")[0] ?? ""}`);
    // The result belongs to the session that ran it (classic static-sweep#4).
    const owner = runtime.sessionId;
    try {
      const result = maskShellResult(await (props.runShell ?? runLocalShell)(command));
      const relayed = !result.interrupted && runtime.sessionId === owner && submit(formatShellForAgent(result), true);
      if (!relayed) toast(shellToast(result));
    } catch (error) {
      toast(`✗ ${maskShellText(command, error instanceof Error ? error.message : String(error))}`);
    }
  };

  /** Enter in the composer; the answer tells it whether to empty its
   * draft. The runtime decides "send or queue": a turn may have ended
   * since the composer read `busy`. */
  const submit = (text: string, relay = false): boolean => {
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
    return afterOutcome(runtime.submit(text, relay), wasDown);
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
    onSend: (text) => submit(text),
    onQueue: (text) => submit(text),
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
    onShell: (command) => void runShellLine(command),
    onNotice: (notice) => setNav((state) => withNotice(state, notice)),
    // Tab on an empty composer: a region drawn without the keys takes them
    // back (plan P2), else the last Thread object.
    onFocusThread: () => {
      if (!region.focus()) focusThread();
    },
    onEnterEmpty: () => viewKey("return"),
    onHelp: () => viewKey("f1"),
    onToast: toast,
    onQuit: () => props.onQuit(),
    onGlobalKey: viewKey,
    // Esc the composer did not use: a page beside the chat without the keys
    // closes, then a viewer, a child Thread, a Tasks list without the keys.
    // True: it closed something, so it is not the first Esc of a rewind (R3).
    onEscape: () => {
      if (asideOpen()) return region.escape();
      return sides.escape() || region.escape();
    },
  };

  // Slash commands: the command layer's port (lane UX-S6c, `commands/`).
  const slash: SlashPort = commands.port;

  // ── the mouse (plan M1, P5; nothing arrives with `--no-mouse`) ──────────
  /** A wheel notch over the Thread's column: the command layer's text page,
   * the Sessions page or a full-width page under it, else the Thread by
   * `WHEEL_ROWS`. */
  const threadWheel = (direction: string): void => {
    const up = direction === "up";
    if (commands.pageOpen()) return void commands.keyboard({ name: up ? "pageup" : "pagedown" });
    if (sessions.isOpen()) return void sessions.key(direction);
    if (pagesOpen() && !asideOpen()) return void pages.key(direction);
    setNav((state) => scrollBy(state, up ? WHEEL_ROWS : -WHEEL_ROWS, up ? maxScroll(input()) : 0));
  };
  /** A wheel notch over the side column: the page beside the chat, else the
   * viewer or the Tasks list under the pointer, with or without the keys. */
  const sideWheel = (direction: string): void => {
    const chord = WHEEL_CHORD[direction];
    if (chord === undefined) return;
    if (asideOpen()) return void pages.key(chord);
    if (region.viewerDrawn()) return sides.key(chord);
    tasksList.key(chord);
  };
  /** A click on the side column gives it the keys; on the Tasks dock that is
   * on screen without being open, it opens as Ctrl+T does. */
  const sideClick = (): void => {
    if (region.focus() || sideHasKeys() || pageHasKeys()) return;
    if (sideMode() === "dock") sides.globalKey("ctrl+t");
  };
  /** A click on the Thread or the composer takes the keys back from the side column. */
  const mainClick = (): void => {
    if (sideHasKeys() || (asideOpen() && pageHasKeys())) region.blur();
  };

  /** A click on a Thread row opens or closes its block (`discloseRow`).
   * Under a page, the Sessions inbox or the help page those rows are the
   * pane's, and a click is not for the Thread. */
  const threadClick = (row: number): void => {
    if (pagesOpen() || sessionsOpen() || commands.hasKeys() || objects().menu) return;
    setObjects({ ...objects(), ...discloseRow(currentObjectSelection(), screen().thread, row).state });
  };

  const ComposerComponent = props.composer ?? Composer;
  return (
    <>
      <ShellLayout
        screen={screen()}
        width={dims().width}
        height={dims().height}
        side={asideOpen() ? asideColumn() : sides.frame().panel}
        sideMode={sideMode()}
        sideWidth={sideColumn().width}
        onComposerRows={(rows) => setComposerRows(Math.max(1, rows))}
        mouse={{ threadWheel, sideWheel, sideClick, mainClick, threadClick }}
        composer={
          <ComposerComponent
            host={host}
            events={events}
            ports={{ slash }}
            focused={!objectsActive() && !dockFocused() && !sideHasKeys() && !sessionsOpen() && !pageHasKeys() && !commands.hasKeys()}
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
