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
import { type SessionView, turnsOf } from "../../../r4-console-core/src/view/index";
import { copyText } from "../lib/clipboard";
import { shouldSignalCompletion, restoreTitle, signalCompletion } from "../lib/completion-attention";
import { formatShellForAgent, formatShellPreview, maskShellResult, maskShellText, runLocalShell, shellEcho, stopNewestLocalShell } from "../lib/local-shell";
import { type SelectionRenderer, copiedToast, copySelection, wireSelectionCopy } from "../lib/selection-copy";
import {
  AUTOPILOT_NOTICE,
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
import { startPagePoll } from "./pages/controller";
import { jobOf, startedLoop } from "./pages/jobs-watch";
import { readPlanFile } from "./pages/plan-file";
import { joinDraft } from "./pages/research-actions";
import { consolePrefs } from "./settings/prefs";
import { paneChrome } from "./pane";
import { type DockEnv, type DockScrollPosition, dockPage, dockRoom, guardMsOf, withDockScroll } from "./dock";
import { menuKey, openMenu } from "./menu/model";
import { menuRows, verbFooterKeys } from "./menu/render";
import type { MenuState } from "./menu/types";
import {
  type ObjectAction,
  type ObjectControllerState,
  type ObjectSelection,
  RETRYING,
  type TurnVerbId,
  type TurnVerbPort,
  discloseRow,
  discloseTurn,
  initialObjectState,
  moveObjectFocus,
  objectKey,
  objectMenu,
  objectTitle,
  resolveObjectAction,
  retryableTurn,
  runTurnVerb,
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
  type Severity,
  noticesRead,
  withToast,
  withoutToast,
} from "./state/nav";
import { STOPPING, returnedDraft, stoppedToast } from "./state/stop-return";
import { switchSaid } from "./state/mode-notice";
import { OFFLINE_REFUSED, QUEUED_FOR_RESTART, modeUnchanged } from "./state/status-words";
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
import { type ConsoleNote, ConsoleNotes, isNoteBlock, noteFooterKeys, noteOfBlock, withConsoleNotes } from "./thread/console-notes";
import { queuedLine, seededExpand, takenBack, userLine, withLocalRows } from "./thread/local-rows";
import { SWITCHING, SessionsController } from "./state/sessions";
import type { BridgePort } from "./state/wire-tap";
import { setTourColumn } from "../lib/tour-shell";
import { asideCols, asideRows, pageAside } from "./tasks/aside";
import { sideOwnsKeys } from "./tasks/side-menu";
import { createSideController, NO_ASK_WAITING } from "./tasks/controller";
import { createRegionFocus } from "./tasks/region";
import { type VerbPort, runVerb } from "./tasks/run-verb";
import { PAGE_BELOW, type SideMode, type TasksSetting } from "./tasks/types";
import type { Row } from "../../../r4-console-core/src/render/index";
import { type CommandHost, type KeyVerdict, createCommandLayer, overlayFooter } from "./commands";
import { BackgroundWork } from "./commands/background";
import { openTeamTask } from "./commands/team";
import type { HelpFocus } from "./help";
import { type ViewerController, createViewerController } from "./viewers";
import { type FoundRoot, knownRoot, sessionRoot } from "./viewers/workspace-root";
import { type EditTerminal, editWorkspaceFile } from "./viewers/edit-file";
import { gitChanges, revertGitPath } from "./viewers/git-source";
import { launchWorkspace } from "../lib/resolve-python";

export interface Shell2Props {
  /** The bridge client; null starts with no bridge (offline). */
  bridge: BridgePort | null;
  /** Ctrl+C twice, `/quit`: the host stops the bridge and restores the terminal. */
  onQuit: () => void;
  /** The runtime, once made: the host shuts it down on exit. */
  onRuntime?: (runtime: SessionRuntime) => void;
  now?: () => number;
  /** How long a card that arrived refuses keys as answers, milliseconds
   * (`dock/guard.ts`). Default: `R4_CARD_GUARD_MS`, else 600; 0 under a
   * test runner. */
  cardGuardMs?: number;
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
  /** Ctrl+C while a `!cmd` runs (2026-12-24, audit G18); default:
   * `lib/local-shell.ts` `stopNewestLocalShell`. */
  stopShell?: () => void;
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

const NOTHING_TO_SEND = "nothing to send";
/** Ctrl+Enter with a queue, and Ctrl+B on a running turn (2026-12-24). */
export const SENT_NOW = "stopping the turn: the queued message goes next";
export const BACKGROUND_HINT = "the turn goes on in the background · you are told when it ends";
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

/** After `running <command>`: where the result of a `!command` goes. */
export const SHELL_GOES_TO_AGENT = " · its output goes to R4";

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
      setNav((state) => withoutToast(state, NO_ASK_WAITING, dock.hasFocus()));
      pending = null;
      setVersion((n) => n + 1);
    }, FRAME_MS);
  };
  // 2026-12-24 (audit G11, G12): what the runtime says with a severity (a
  // job that ended, a search server's start) is a toast kept for `/log`.
  const runtime = new SessionRuntime({ bridge: props.bridge, now, onChange: repaint, onNotice: (notice) => toast(notice.text, notice.severity), onProjectJob: (event) => projectJob(event), onStopped: (_end, returned, dropped) => stopped(returned, dropped), planNote: true, onBackground: (message) => background.turn(message, now(), now) });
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
      draft: () => composerModel?.draft() ?? "",
      // UX review 2026-12-30: keys typed as a card appears are not answers.
      now,
      lastKeyAt: () => lastKeyAt,
      width: () => dims().width,
      clearToast: (text) => setNav((state) => withoutToast(state, text, true)),
    },
    repaint,
    guardMsOf(process.env, props.cardGuardMs),
  );
  /** When the last key was pressed, anywhere (the dock's type-ahead guard). */
  let lastKeyAt: number | undefined;
  const dockFocused = (): boolean => (version(), dock.hasFocus());
  let composerModel: ComposerModel | undefined;
  /** The person types, or something other than a page has the keys. */
  const busyElsewhere = (): boolean => (composerModel?.draft() ?? "") !== "" || objectsActive() || sideHasKeys() || sessions.isOpen() || commands.hasKeys();
  /** No focus steal (plan section 2.3): an Ask that arrives while the
   * composer holds a draft stays one row until Ctrl+G. An open page (the
   * Tasks list, the Sessions inbox) counts as typing: an Ask does not take
   * the keys from it. The dock knows the Thread on screen (a child's Ask). */
  const dockEnv = (): DockEnv => {
    const taskId = sides.taskId();
    const typing = busyElsewhere() || pageHasKeys();
    return taskId === undefined ? { typing } : { typing, taskId };
  };

  const toast = (text: string, severity?: Severity): void => {
    setNav((state) => withToast(state, text, now(), severity));
    setClock(now());
  };
  /** The turn the user stopped is over (rubric-22): `stopping the turn`
   * goes, and what was queued behind it is back in the composer. */
  const stopped = (returned: readonly string[], dropped: readonly string[]): void => {
    const draft = composerModel?.draft() ?? "";
    const next = returnedDraft(returned, draft);
    if (next !== null) composerModel?.setDraft(next);
    // A `!command`'s waiting result is not sent either: its command is named.
    const said = stoppedToast(returned.length, draft, dropped.map(userLine));
    if (said === null) return void setNav((state) => withoutToast(state, STOPPING, true));
    toast(said);
  };
  /** The user's clock: a wire time is never shown as the UTC it came in. */
  const tzOffsetMin = (): number => props.tzOffsetMin ?? localOffsetMin(now());

  // Lane UX-S6b: the viewers wrap the Tasks region (one side column, one key layer).
  /** The session's workspace (its worktree, else the launch workspace):
   * where a file, a git diff and the editor look (lane knowledge, 2026-12-24). */
  const workspaceRoot = (): Promise<FoundRoot> => sessionRoot({ request: (m, p, t) => runtime.request(m, p, t), launch: launchWorkspace });
  const viewers = createViewerController({
    runtime,
    toast,
    width: () => dims().width,
    height: () => dims().height,
    version,
    spinnerFrame: frame,
    now: clock,
    utcOffsetMin: tzOffsetMin,
    copy: props.copy ?? ((text) => void copyText(text)),
    // A viewer verb's slash line (2026-12-24); `commands` is made below.
    runCommand: (line) => void commands.port.dispatch(line),
    // 2026-12-24 (teams, audit TEAM-8): `talk to <role>` switches to the
    // role's own session by the Sessions switch path; `sessions` is made below.
    openSession: (id) => void sessions.resume(id),
    // Lane knowledge (2026-12-24): a file and a git diff are read from the
    // session's worktree, not the console's cwd (audit D-3); the terminal
    // shares its last lines as a relay and knows whether it has the keys.
    workspaceRoot: () => workspaceRoot(),
    relay: (text) => submit(text, true),
    focused: () => region.sideKeys() && !tasksList.hasKeys(),
    online: () => props.bridge !== null,
    openPages: () => {
      region.pageOpened();
      pages.restore();
    },
  });
  props.onViewers?.(viewers);
  const tasksList = createSideController({
    openView: viewers.openTask,
    // 2026-12-24 (teams): Enter on a team-up, a role, a loop or a plan run
    // opens its detail viewer; `talk` on a role its own session.
    openDetail: viewers.openDetail,
    openSession: (id) => void sessions.resume(id),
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
      open: (askId, grant) => void dock.open(runtime.view(), askId, grant),
      hasCard: () => dock.hasFocus(),
    },
  });
  const sides = viewers.wrap(tasksList);
  /** A viewer opened from a page takes its place, and Esc in it shows the
   * page again (2026-12-25); the pages a form alone was on are gone. */
  const fromPage = (open: () => void): void => (pages.parked() ? viewers.fromPage(open) : open());
  /** `/term`, `/term new|kill|share [lines]` (audits T1 to T3, 2026-12-24):
   * a page gives way and the terminal viewer takes the command. */
  const openTerminal = (args: string): boolean => {
    pages.close();
    return viewers.terminal.command(args);
  };
  /** A key while the terminal viewer has the keys and the shell is typing:
   * the shell's, before every other layer (Ctrl+C, Esc, Tab and Ctrl+P are
   * the shell's too). Ctrl+] gives the keys back. */
  const terminalKey = (key: KeyEvent): boolean => {
    if (pageHasKeys() || sessions.isOpen() || commands.hasKeys() || !viewers.terminal.capture(key)) return false;
    key.preventDefault();
    key.stopPropagation();
    return true;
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
    // Parity wave 2026-12-24 (lane sessions; audit compute IC-22..IC-26):
    // ^E shows the project list; ^N with a server and `. s` run the frozen
    // command through the port; a sub-agent of this session is its Task.
    openProjects: () => void commands.route({ kind: "page", page: "projects" }),
    command: (line) => void commands.port.dispatch(line),
    openTask: (taskId) => showTask(taskId),
  });
  /** A Task of the session on screen, in place of a page (IC-26, A24). */
  const showTask = (taskId: string): void => {
    pages.close();
    // A team-up, loop or plan run has a viewer of its own (lane teams,
    // 2026-12-25): its child Thread is empty.
    if (!viewers.openDetail(taskId)) sides.openTask(runtime.sessionId, taskId);
  };
  /** `/loops detail|status <id>`: the loop's viewer (LOOP-3). */
  const showLoop = (id: string): void => {
    pages.close();
    viewers.openWork("loop", id, `loop ${id}`);
  };
  /** A `/project` job said something (2026-12-25): the Research page has
   * it, and the loop a `/project run` started opens (teams RES-2), unless
   * that would take the person away from something: the toast names it. */
  const projectJob = (event: unknown): void => {
    pages.projectJob(event);
    const loop = startedLoop(event);
    if (loop !== "" && pages.yieldsToLoop() && !busyElsewhere() && !dock.hasFocus()) showLoop(loop);
  };
  /** `!cmd` runs and backgrounded turns, for `/bg` (audits slash A13, keys C2). */
  const background = new BackgroundWork();
  /** What the console itself leaves in the Thread: a run that started
   * (2026-12-30, rubric-17; `thread/console-notes.ts`). */
  const consoleNotes = new ConsoleNotes();
  /** The page on top; the controller is made just below. */
  let pagesTop: () => ReturnType<PagesController["top"]> = () => undefined;
  // Lane UX-S6a: the pages, drawn in place of the Thread like the inbox.
  const pages: PagesController = new PagesController({
    host: {
      request: (m, p, t) => runtime.request(m, p, t),
      view: () => runtime.view(),
      listed: () => runtime.listed(),
      bridge: () => runtime.status,
      exceptions: () => runtime.exceptions(),
      attention: () => attention(runtime.viewState(), runtime.sessionId),
      // INT W6: `/log` notices (P10), the Settings Console rows (O5), a
      // Compute job row's Enter (O1, PG1).
      notices: () => nav().history,
      // 2026-12-24 (lane pages): the promise, so a Settings switch reads its row again once the command ran.
      runCommand: (line) => Promise.resolve(commands.port.dispatch(line)),
      // 2026-12-24 (lane runs, audit WJ-18): the run a form started is shown.
      // A Compute job row too (`job:<id>`).
      openRun: (executionId) => fromPage(() => viewers.openRun(executionId)),
      // 2026-12-30 (UX review persona-12): the log of a job of this session.
      openJobLog: (jobId) => fromPage(() => viewers.open({ kind: "log", sid: runtime.sessionId, title: `job ${jobId}`, jobId })),
      // 2026-12-24 (lane pages, IC-13/14/18): the Settings rows' values and the mouse switch.
      console: { prefs: () => consolePrefs({ bell: bellSwitch(), mouse: renderer.useMouse, tasks: props.tasksSetting }), toggleMouse: () => void toggleMouse() },
      // Lane knowledge, 2026-12-24 (audits D1, D2, D5): the Changes page's
      // diff viewer, git in the session's workspace, and the editor.
      openDiff: (path, source) => fromPage(() => viewers.open({ kind: "diff", sid: runtime.sessionId, title: path, path, ...(source === "git" ? { source } : {}) })),
      gitChanges: async () => {
        const root = knownRoot(await workspaceRoot());
        return { root, changes: gitChanges(root) };
      },
      gitRevert: async (root, path) => revertGitPath(root, path),
      editFile: async (root, path) => editWorkspaceFile(root, path, renderer as unknown as EditTerminal),
      // 2026-12-25 (teams RES-1, RES-3, RES-4): the Research page.
      researchPlan: readPlanFile,
      projectCommand: (line) => commands.runForPage(line),
      draft: (text, kind) => {
        const next = composerModel === undefined ? null : joinDraft(composerModel.draft(), text, kind);
        if (next !== null) composerModel?.setDraft(next);
        return next !== null;
      },
    },
    now,
    tzOffsetMin,
    onChange: repaint,
    toast: (text) => toast(text),
    clearToast: (text) => setNav((state) => withoutToast(state, text, true)),
    quit: () => props.onQuit(),
    // 2026-12-30 (rubric-06): Ctrl+W gives a page beside the chat the whole width.
    canAside: (): boolean => pageAside(pagesTop(), dims().width),
    record: (sid, text, open) => {
      consoleNotes.add(sid, text, now(), open);
      repaint();
    },
  });
  pagesTop = () => pages.top();
  const pagesOpen = (): boolean => (version(), pages.isOpen());
  /** The Sessions inbox is a full-width page; the side column hides under it. */
  const sessionsOpen = (): boolean => (version(), sessions.isOpen());
  /** Lane L4 2026-12-04 (plan P1): the open page is drawn beside the chat. */
  const asideOpen = (): boolean => (version(), pageAside(pages.top(), dims().width) && !pages.isWide());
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
  // The tour's box stays in the chat column (2027-01-01, tui-next-rubric-24:
  // at 200 columns it was painted across the docked Tasks column).
  setTourColumn(composerWidth);
  onCleanup(() => setTourColumn(null));

  const objectsActive = (): boolean => {
    version();
    return objects().focusId !== undefined || objects().menu !== undefined;
  };

  const objectUi = (): Pick<ScreenInput, "keys"> => {
    if (!objectsActive() || sideHasKeys() || dock.hasFocus() || pageHasKeys()) return {};
    const menu = objects().menu;
    return { keys: menu ? verbFooterKeys(menu.model.items) : noteFooterKeys(OBJECT_THREAD_KEYS, KEY.open, focusedNote()) };
  };

  /** The console's own line of the Thread that is selected, if one is. */
  const focusedNote = (): ConsoleNote | undefined => noteOfBlock(consoleNotes.of(runtime.sessionId), objects().focusId);

  /** Enter on a line the console left in the Thread (2026-12-31): it runs
   * the line's command (the run it names, the form of a run that did not
   * start). A line with none does nothing, and its footer names no Enter;
   * it never answers with the words of a block that has no detail. */
  const noteEnter = (chord: string): boolean => {
    if (chord !== "enter" || !isNoteBlock(objects().focusId)) return false;
    const open = focusedNote()?.open;
    if (open === undefined) return true;
    setObjects({ ...objects(), focusId: undefined });
    void commands.port.dispatch(open);
    return true;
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
    if (sessions.isOpen()) return "sessions";
    if (pageHasKeys()) return "page";
    if (sideHasKeys()) return viewers.state() !== null && !tasksList.hasKeys() ? "viewer" : "tasks";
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
  /** A Thread turn's verbs (INT W5; 2026-12-24, parity rows G21, G22 and
   * keys C10 to C13: every turn has them, `details` opens the turn's blocks,
   * `save` and `fork` run their commands): `objects/turn-verbs.ts`. */
  const turnVerbPort: TurnVerbPort = {
    view: () => runtime.view(),
    rewindTo: (turnId) => runtime.rewindTo(turnId),
    submit: (text) => void submit(text),
    // `edit` of a `!command`'s turn brings the command back, not the
    // message its result was sent in (2026-12-30, rubric-15).
    setDraft: (text) => composerModel?.setDraft(userLine(text)),
    dispatch: (line) => void commands.port.dispatch(line),
    disclose: (turnId) => setObjects({ ...objects(), ...discloseTurn(currentObjectSelection(), turnId).state }),
    toast: (text) => toast(text),
  };
  const turnVerb = (turnId: string, verb: TurnVerbId): void => runTurnVerb(turnVerbPort, turnId, verb);
  /** Enter on an empty composer (keys C5, 2026-12-24): the failed last turn
   * is sent again; else what the key did before (a dead bridge restarts). */
  const enterEmpty = (): void => {
    const failed = runtime.status === "down" ? undefined : retryableTurn(runtime.view());
    if (failed === undefined) return viewKey("return");
    toast(RETRYING);
    turnVerb(failed.id, "retry");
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
    chrome: () => paneChrome(runtime.view(), { attention: attention(runtime.viewState(), runtime.sessionId), exceptions: runtime.exceptions(), glyphs: activeGlyphOptions() }),
    onChange: repaint,
    openPage: (page, target) => {
      // `/term …`: the terminal is a viewer in the side column (audit T1).
      if (page === "term") return openTerminal(target ?? "");
      region.pageOpened();
      // `/log` lists the notices: the footer stops counting them (audit G12).
      if (page === "log") setNav(noticesRead);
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
    // Parity wave 2026-12-24 (lane sessions; audit slash A5, A13, A24).
    tab: (verb, index) => void sessions.tab(verb, index),
    openLoop: showLoop,
    jobsOnScreen: () => pages.showsJob("") || viewers.state()?.target.kind === "loop",
    jobShown: (raw) => pages.showsJob(jobOf(raw, "")?.id ?? ""),
    openTeam: (id) => void openTeamTask({ request: (m, p, t) => runtime.request(m, p, t), openTask: showTask, toast }, id),
    // 2026-12-25 (chat G33): the side questions are a viewer beside the chat.
    sideQuestion: (question) => {
      pages.close();
      viewers.sideQuestion(question);
    },
    background: () => background.list(),
    now,
    mode: () => runtime.view().session.mode,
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
  // The same tick asks the slow status reads (2026-12-24, audit G08/G09):
  // `pollStatus` spaces itself out and reads nothing while the bridge is down.
  const pollTick = (): void => {
    void runtime.pollTasks();
    void runtime.pollStatus();
  };
  const poller = pollMs > 0 ? setInterval(pollTick, pollMs) : null;
  // 2026-12-24 (lane pages, IC-02): the page poll, only where the task poll runs (never in a test).
  const stopPagePoll = startPagePoll(pages, pollMs > 0);
  const afterStart = (): Promise<unknown> => Promise.all([sessions.refresh(false, true), pollMs > 0 ? runtime.pollTasks() : 0]);
  onMount(() => void runtime.start().then(afterStart));
  onCleanup(() => {
    clearInterval(timer);
    if (poller) clearInterval(poller);
    stopPagePoll();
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

  /** The session's view as the Thread draws it (2026-12-30): with what the
   * user answered and a `!command`'s result as rows of their own. Verbs,
   * the rewind and the dock's answers keep reading `runtime.view()`. */
  const drawnView = (): SessionView => withConsoleNotes(withLocalRows(runtime.view()), consoleNotes.of(runtime.sessionId));
  /** The queue as its rows say it: a `!command`'s result that waits for
   * the running turn is the command and its exit code, never the message
   * written for the model (review of rubric-15). */
  const queuedShown = (): readonly string[] => runtime.queued().map(queuedLine);
  /** Up on the empty composer: a waiting result comes back as its command,
   * and a toast says the result was not sent. */
  const takeBack = (): string | undefined => {
    const raw = runtime.takeBack();
    if (raw === undefined) return undefined;
    const taken = takenBack(raw);
    if (taken.toast !== undefined) toast(taken.toast);
    return taken.text;
  };

  const input = (): ScreenInput => {
    version();
    return {
      view: drawnView(),
      state: runtime.viewState(),
      width: dims().width,
      height: dims().height,
      now: clock(),
      spinnerFrame: frame(),
      nav: nav(),
      composerRows: composerRows(),
      queued: queuedShown(),
      liveTokens: runtime.liveTokens(),
      exceptions: runtime.exceptions(),
      chrome: runtime.chrome(),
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
    // 2026-12-24 (lane pages): `true`, this draw is read for its footer only (the page's size is the column's).
    const footer = pageHasKeys() ? pages.page(paneBase(frameInput), width, toastText, true).footer : full.footer;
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
  /** While a setup overlay has the keys the footer names Esc alone, not
   * the chat's keys (`commands/overlay-footer.ts`, 2026-12-30 rubric-07). */
  const underOverlay = (shown: Screen, width: number, toastText: string): Screen => {
    const keys = commands.overlayKeys();
    if (keys === undefined) return shown;
    const chrome = paneChrome(runtime.view(), { attention: attention(runtime.viewState(), runtime.sessionId), exceptions: runtime.exceptions(), toast: toastText, glyphs: activeGlyphOptions() });
    return overlayFooter(shown, keys, chrome, width);
  };
  const screen = createMemo(() => {
    const frameInput = input();
    props.title?.set(sessions.title());
    const width = Math.max(MIN_WIDTH, frameInput.width);
    const toastText = toastAt(frameInput.nav, frameInput.now);
    if (!sessionsOpen()) {
      const based = behindOverlay(baseScreen(frameInput, width, toastText));
      return underOverlay(commands.screen(withObjectMenu(based, composerWidth()), width, toastText), width, toastText);
    }
    const inbox = sessions.page(paneBase(frameInput), width, frameInput.now, toastText);
    // The help page opened from the inbox stands over it (F1, 2026-12-30).
    return commands.pageOpen() ? commands.screen(inbox, width, toastText) : inbox;
  });

  // Object focus and disclosure never cross the real Thread boundary.
  createComputed(() => {
    version();
    const sid = runtime.sessionId;
    const taskId = sides.taskId();
    setObjects((current) => {
      const scoped = current.sid === sid && current.taskId === taskId ? current : initialObjectState(sid, taskId);
      // A `!command`'s result starts open; the state says so, so that Enter
      // on it closes it (`thread/local-rows.ts`).
      const expand = seededExpand(scoped.expand, drawnView(), taskId);
      return expand === scoped.expand ? scoped : { ...scoped, expand };
    });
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
      view: drawnView(),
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
      case "open_page":
        // Keys C14 (2026-12-24): a citation's artifact, on the Knowledge page.
        leaveObjectForOwner(selection);
        region.pageOpened();
        pages.openRoute(action.page, action.target);
        return;
      case "unavailable":
        toast(action.verb ? `${action.verb}: ${action.reason}` : action.reason);
        return;
    }
  };

  const openObjectMenu = (selection: ObjectSelection, objectId: string): void => {
    const items = objectMenu(selection, objectId).filter((item) => item.available);
    const model = openMenu(objectTitle(selection, objectId), items);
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
    if (noteEnter(chord)) return;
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
    const face = dock.face(frameInput.view);
    const next = dockPage(face, ctx, dockRoom(face, ctx, ui.height ?? MIN_HEIGHT, fixed), previewScroll(), chord);
    if (!next) return false;
    setPreviewScroll(next);
    return true;
  };

  /** Ctrl+C while a card has the keys and a turn runs: the live line says
   * `^C stop`, so the one press stops the turn, with a draft too (keys
   * typed as the card came up are in the composer since 2026-12-30; the
   * composer's own Ctrl+C would clear them first and stop nothing). A
   * running `!command` keeps its Ctrl+C (the composer stops it). */
  const stopUnderCard = (chord: string): boolean => {
    if (chord !== "ctrl+c" || !runtime.busy() || runtime.shellRunning()) return false;
    events.onStop();
    return true;
  };

  /** A key while the card has the keys (the composer is not focused). PgUp
   * and PgDn page its evidence; answers stay the card's own one decision.
   * The rest goes to the composer or the shell as before. */
  const dockKeyboard = (key: KeyEvent): boolean => {
    const chord = chordOf(key);
    if (pageDock(chord)) return true;
    if (dock.key(runtime.view(), chord)) return true;
    if (stopUnderCard(chord)) return true;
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
    if (chord === "tab" && (wideToSide() || region.blur())) return;
    if (pageToComposer(key, chord)) return;
    pagesChord(chord);
  };

  /** Tab on a page that Ctrl+W widened (2026-12-31): it goes back beside
   * the chat and the chat has the keys, as Tab does on a side page. */
  const wideToSide = (): boolean => pages.sideAgain() && (region.blur() || true);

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
    // 2026-12-24 (lane pages): `.` on a document with verbs and the filter of `/log` are the page's own typing.
    if (pages.typesHere(chord)) return false;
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
    // Help over the Sessions page (2026-12-30): the key is that page's.
    if (sessions.isOpen()) return sessionsChord(chord);
    if (PAGE_THROUGH.has(chord)) pages.close();
    viewKey(chord);
  };

  /** The command layer's part of a key while the Sessions page is open
   * (UX review 2026-12-30, persona-20: F1 did nothing there). F1 opens the
   * help page over the inbox, and that page has the keys until it closes;
   * every other key is the inbox's. */
  const overSessions = (key: KeyEvent): KeyVerdict => {
    if (commands.pageOpen()) return commands.keyboard(key);
    return chordOf(key) === "f1" && commands.globalKey("f1") ? "used" : "none";
  };

  /** A page of lane UX-S6a or a viewer of lane UX-S6b has the keys: their
   * own F5 (refresh) and typing must not become a removed-key toast or a
   * saved chord of the command layer. So it is while the verb menu of a
   * Tasks row is open (2026-12-31, `tasks/side-menu.ts`). */
  const ownKeysOpen = (): boolean => pageHasKeys() || (sideHasKeys() && sideOwnsKeys(viewers.state(), tasksList.side()));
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
    const verdict = sessions.isOpen() ? overSessions(key) : !commands.hasKeys() && ownKeysOpen() ? globalOnly(key) : commands.keyboard(key);
    if (verdict === "used") {
      key.preventDefault();
      key.stopPropagation();
    }
    return verdict !== "none";
  };

  const afterSideKeyboard = (key: KeyEvent): boolean => {
    if (dock.takesKeys()) {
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

  /** The layers below the command layer and the Sessions page. True: a
   * layer above the composer used the key. */
  const lowerKeyboard = (key: KeyEvent): boolean => {
    if (pageHasKeys()) {
      pageKeyboard(key);
      return true;
    }
    if (sideHasKeys()) {
      key.preventDefault();
      sideKeyboard(key);
      return true;
    }
    if (afterSideKeyboard(key)) return true;
    threadKey(key);
    return false;
  };

  useKeyboard((key) => {
    lastKeyAt = now();
    // Keys consumed by a page, Sessions, Tasks or a card never reach the
    // composer model, but they still dismiss its persistent mode notice,
    // and an error toast that waited for a key (plan S16).
    if (nav().notice !== "") setNav((state) => withNotice(state, null));
    setNav(afterKey);
    if (terminalKey(key)) return;
    // 2026-12-25: a key of another layer (the Esc that closed a page) is
    // never half of the composer's Esc Esc.
    if (frameKey(key) || commandKey(key) || sessionsKey(key) || lowerKeyboard(key)) composerModel?.keyElsewhere?.();
  });
  // A paste while a card has the keys is the card's note, not a draft.
  // A page, Tasks list or focused Thread object takes no paste at all.
  usePaste((event) => {
    // A paste while the terminal types is the shell's (bracketed when it asked).
    if (!sessions.isOpen() && !pageHasKeys() && viewers.terminal.paste(pastedText(event))) return event.preventDefault();
    if (sessions.isOpen() || pageHasKeys() || sideHasKeys()) event.preventDefault();
    else if (dock.paste(pastedText(event), runtime.view())) event.preventDefault();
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
    const shown = shellEcho(command).split("\n")[0] ?? "";
    // The result is sent to the agent as the next message: said before it
    // happens (UX review 2026-12-30, rubric-15).
    toast(`running ${shown}${runtime.status === "offline" ? "" : SHELL_GOES_TO_AGENT}`);
    // The live line names it and its stop key until it ends (audit G18).
    const shell = runtime.shellStarted(shown.replace(/^\$ /u, ""));
    // The result belongs to the session that ran it (classic static-sweep#4).
    const owner = runtime.sessionId;
    // A13 (2026-12-24): `/bg` lists it; the label is the masked echo.
    const work = background.shell(shellEcho(command), now());
    try {
      const result = maskShellResult(await (props.runShell ?? runLocalShell)(command));
      work.ended(result, now());
      const relayed = !result.interrupted && runtime.sessionId === owner && submit(formatShellForAgent(result), true);
      if (!relayed) toast(shellToast(result));
    } catch (error) {
      work.ended(null, now());
      toast(`✗ ${maskShellText(command, error instanceof Error ? error.message : String(error))}`);
    } finally {
      runtime.shellEnded(shell);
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
    queued: () => (version(), queuedShown()),
    mode: () => (version(), runtime.view().session.mode),
    sessionId: () => (version(), runtime.sessionId),
    readOnly: () => (version(), sides.readOnly()),
    shellRunning: () => (version(), runtime.shellRunning()),
    turnEndedAt: () => (version(), runtime.turnEndedAt()),
  };
  const events: ComposerEvents = {
    onSend: (text) => submit(text),
    onQueue: (text) => submit(text),
    onTakeBack: () => takeBack(),
    onStop: () => {
      // A remote turn is over inside `stop()` (this console only stops
      // watching it): `stopping` is said only of a turn that still runs.
      if (runtime.stop() && runtime.busy()) toast(STOPPING);
    },
    onModeCycle: (next) => {
      if (sessions.switching()) return refuse(SWITCHING);
      const owner = runtime.sessionId;
      if (runtime.status !== "up" || owner === "") return refuse(modeUnchanged(runtime.status));
      // The owner snapshot is the only mode change. This mutation is not a
      // turn: it neither takes the turn lock nor releases queued messages.
      // rubric-23: the line `/mode <name>` gives, from the same table.
      const changed = (reply: unknown): void => {
        if (runtime.sessionId !== owner) return;
        const said = switchSaid(reply, next);
        // Autopilot's line is the composer's warning, which stays until the
        // next key: the line of the mode before it must not cover it.
        if (said === AUTOPILOT_NOTICE) setNav((state) => withoutToast(state, state.toast, true));
        else toast(said);
      };
      void runtime.request("set_interaction_mode", { mode: next }, 0).then(changed, (error: unknown) => {
        if (runtime.sessionId !== owner) return;
        const detail = error instanceof Error ? error.message : String(error);
        toast(`mode unchanged — switch to ${next} failed: ${detail}`);
      });
    },
    onShell: (command) => void runShellLine(command),
    // 2026-12-24: Ctrl+C on a running `!cmd` (G18), Ctrl+Enter with a
    // queue (G20), Ctrl+B on a running turn (keys audit row 2).
    onStopShell: () => (props.stopShell ?? stopNewestLocalShell)(),
    onSendQueuedNow: () => {
      if (runtime.sendQueuedNow()) toast(SENT_NOW);
    },
    onBackground: () => {
      if (runtime.background()) toast(BACKGROUND_HINT);
    },
    onNotice: (notice) => setNav((state) => withNotice(state, notice)),
    // Tab on an empty composer: a region drawn without the keys takes them
    // back (plan P2), else the last Thread object.
    // Ctrl+Up (`direct`) goes to the Thread whatever is drawn beside it.
    onFocusThread: (direct) => {
      if (direct || !region.focus()) focusThread();
    },
    onEnterEmpty: enterEmpty,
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
            invite={commands.overlayKeys() === undefined}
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
