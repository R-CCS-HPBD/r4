/**
 * The viewers in the running app (lane UX-S6b, the mount): one signal of
 * `ViewerState`, the reads, and a wrap of lane UX-S4's `SideController` so
 * the app keeps one side region. Every decision is in the pure modules
 * (`targets.ts`, `keys.ts`, `placement.ts`, `frame.ts`).
 *
 * **Who has the keys.** The Tasks list and its menu while they are open
 * (Ctrl+T over a viewer opens the list; Esc gives the keys back to the
 * viewer); else an open viewer; else what the app routes as before. A
 * viewer is a page for the dock's "no focus steal": an Ask that arrives
 * does not take the keys from it, and Ctrl+G closes it to show the card.
 *
 * **Where it is drawn** (`viewerPlacement`): a page under 100 columns; from
 * 100 a column beside the Thread at the pane's width (`viewerCols`: 38 %,
 * 45 % from 140), below Tasks in that column from 160; Enter gives it the
 * whole page and takes it back (2026-12-24). While the Tasks list has the
 * keys the list is drawn as before and the viewer waits.
 */

import { type Accessor, createComputed, createMemo, createSignal } from "solid-js";
import { type Row, formatBytes } from "../../../../r4-console-core/src/render/index";
import { activeGlyphOptions } from "../settings/active";
import type { ScreenInput, Screen } from "../state/screen";
import type { SideController } from "../tasks/controller";
import { cursorIndex } from "../tasks/list-state";
import { panelRows } from "../tasks/panel";
import { type SideFrame, sideHeight } from "../tasks/side";
import { inputChrome, paneBase, shellScreen } from "../tasks/side-screen";
import { PAGE_BELOW, type SideMode } from "../tasks/types";
import { blockById, type SessionView } from "../../../../r4-console-core/src/view/index";
import { tableGet } from "../../../../r4-console-core/src/view/state";
import { taskEnded, taskIds } from "../../../../r4-console-core/src/tasks/index";
import { KEEP_ID, THAT_CHANGED, answeredVerb } from "../menu/confirm";
import { menuKey, openMenu } from "../menu/model";
import { dagModel } from "./dag-model";
import { FILE_MAX_BYTES, type FileRead, readWorkspaceFile } from "./file-source";
import { citationSteps } from "./citation-steps";
import { type ViewerWindow, viewerFooterKeys, viewerFrame, viewerPageScreen } from "./frame";
import { viewerKey } from "./keys";
import { viewerCols, viewerPlacement } from "./placement";
import { isSessionJobReply } from "./render-job";
import { pickRun } from "./run-pick";
import { artifactTarget, citationPreview, errorText, jobContent, loadPlan, packagePlan, replyContent, taskTarget, tracesPlan } from "./targets";
import { type SideQuestions, createSideQuestions } from "./side-questions";
import { agentRunning, readAgentTarget } from "./targets-agent";
import { type TeamReadPort, detailTarget, readTeamTarget, teamBehind, teamFollowed } from "./targets-team";
import { type ViewerVerb, type ViewerVerbRun, chosenVerb, verbsTitle, viewerVerbs } from "./verbs";
import { tracesLive } from "./render-traces";
import { type ShellSession, type TerminalController, createTerminalController } from "./terminal-controller";
import { shellPageScreen } from "./terminal-frame";
import { readGitDiff } from "./git-source";
import { type FoundRoot, launchNote } from "./workspace-root";
import { stepState } from "./dag-model";
import { type LoadPlan, VIEW_TIMEOUT_MS, type ViewerLoad, type ViewerMode, type ViewerPlacement, type ViewerState, type ViewerTarget, type ViewerContent } from "./types";

/** What the viewers need of the session runtime (`state/runtime.ts`). */
export interface ViewerRuntime extends TeamReadPort {
  readonly sessionId: string;
  /** The bridge's state word; the poll asks nothing unless it is `up`
   * (2026-12-25: a read while it was down started another bridge). */
  readonly status?: string;
  view(): SessionView;
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  /** The durable job row the Tasks poll holds for a job (`state/runtime.ts`
   * `jobRow`); absent, or undefined: the job viewer shows what `get_job`
   * answers alone. */
  jobRow?(jobId: string): unknown;
  /** One page of a sub-agent's log with its record, beside the view
   * (`state/runtime.ts`; 2026-12-25). */
  agentPage?(taskId: string, afterId: number, limit: number): Promise<unknown>;
}

export interface ViewerHost {
  runtime: ViewerRuntime;
  toast(text: string): void;
  width: Accessor<number>;
  height: Accessor<number>;
  /** Changes with the runtime's view. */
  version: Accessor<number>;
  spinnerFrame?: Accessor<number>;
  /** The console's clock, epoch milliseconds: the ages of the Tasks rows
   * drawn above the viewer; default `Date.now`. */
  now?: () => number;
  /** Minutes east of UTC for those rows; absent: UTC. */
  utcOffsetMin?: () => number | undefined;
  /** The workspace a file artifact or a git diff is read from (the
   * session's worktree, `workspace-root.ts`); default the process's cwd.
   * One that is not known to be the session's says so on the viewer. */
  workspaceRoot?: () => string | FoundRoot | Promise<string | FoundRoot>;
  /** Default `readWorkspaceFile`. */
  readFile?: (root: string, path: string) => Promise<FileRead>;
  /** A verb's `copy` (the clipboard); absent: the verb says it cannot. */
  copy?: (text: string) => void;
  /** A verb's `command`: a slash line, run as if typed. */
  runCommand?: (line: string) => void;
  /** Switch the console to session `sessionId` (2026-12-24, audit TEAM-8:
   * talking to one role of a team-up is its own session); absent: the verb
   * says the session's id. */
  openSession?: (sessionId: string) => void;
  /** Send text to the agent as a relay turn (`/term share`, 2026-12-24);
   * true when it was sent or queued. Absent: the terminal says it cannot. */
  relay?: (text: string) => boolean;
  /** The viewer has the keys (the app's region focus); absent: while it is open. */
  focused?: () => boolean;
  /** A fresh PTY session for the terminal; default the classic one. */
  newShellSession?: () => ShellSession;
  /** Show the page a viewer was opened from again (Esc, 2026-12-25). */
  openPages?: () => void;
  /** Default `readGitDiff` (`git diff HEAD -- <path>` in the workspace). */
  readGit?: (root: string, path: string) => Promise<string>;
  /** False offline: a side question cannot be asked. Absent: it can. */
  online?: () => boolean;
}

export interface ViewerController {
  state: Accessor<ViewerState | null>;
  /** Show `target`, replacing what was shown. */
  open(target: ViewerTarget): void;
  /** Open the Artifact `artifactId` of the session on screen; false (and a
   * toast) when it is unknown or has no viewer. */
  openArtifact(artifactId: string): boolean;
  /** The Tasks verb hook (`SideHost.openView`): true when the verb opened a viewer. */
  openTask(view: string, taskId: string): boolean;
  /** Enter on a Task that has a detail viewer (a team-up, a role, a loop,
   * an iteration, a plan run or one of its agents; 2026-12-24): true when
   * it opened one. */
  openDetail(taskId: string): boolean;
  /** A team-up, a loop or a plan run by its id, whether or not it is a
   * Task of this session (2026-12-24, audit LOOP-3, TEAM-11: for the typed
   * routes `/loops detail <id>`, `/teamup status <id>`, `/team status
   * <run>`). The id is read as typed: an unknown one shows the server's
   * error in the viewer. */
  openWork(kind: "team" | "loop" | "planrun", id: string, title?: string): void;
  /** The DAG of a workflow run (I11, 2026-12-04): `""` or `latest` is the
   * newest live run of the session's Tasks, else the newest; an id is a
   * tracked run by exact id or unique prefix (an ambiguous prefix, or no run
   * at all, is a toast); an id never tracked is read as typed. */
  openRun(executionId: string, title?: string): void;
  /** `/btw <question>`, and bare `/btw` (2026-12-25): the page of this
   * session's side questions, at once. */
  sideQuestion(question: string): void;
  /** Run `open`, which opens a viewer from a page: Esc in it shows the page
   * again. When it opened none (a refusal), the page is shown at once. */
  fromPage(open: () => void): void;
  close(): void;
  /** Read the content again (F5; a followed log every few seconds). */
  reload(): void;
  /** Lane UX-S4's side controller with the viewer in its region and keys. */
  wrap(inner: SideController): SideController;
  /** The interactive terminal (`/term`, audit T1, 2026-12-24): its typed
   * forms, and the keys the app hands it before every other layer. */
  terminal: TerminalController;
}

/** A followed log, and a run's graph or a job that has not ended, is read
 * again this often while it is on screen (D2, 2026-12-04: a graph moved
 * only on F5). */
export const LOG_POLL_SECONDS = 3;
export const UNKNOWN_ARTIFACT = "that artifact is not in this session";
export const BLOCK_GONE = "that output is no longer in the session";

const SIDE_MODE: Readonly<Record<ViewerMode, SideMode>> = { page: "page", drawer: "drawer", below: "dock" };

function truncatedNote(read: Extract<FileRead, { ok: true }>): string {
  return read.truncated ? `${read.text}\n… the file is longer: its first ${formatBytes(FILE_MAX_BYTES)} are shown` : read.text;
}

interface ReadDeps {
  host: ViewerHost;
  readFile: (root: string, path: string) => Promise<FileRead>;
  /** The session's side questions, newest first. */
  asked?: SideQuestions["list"];
}

async function requestPlan(deps: ReadDeps, plan: Extract<LoadPlan, { kind: "rpc" }>): Promise<unknown> {
  return deps.host.runtime.request(plan.method, { ...plan.params }, plan.timeoutMs);
}

async function readDag(deps: ReadDeps, plan: Extract<LoadPlan, { kind: "rpc" }>): Promise<ViewerLoad> {
  const detail = await requestPlan(deps, plan);
  const second = packagePlan(detail);
  // WJ-21 (2026-12-24): a definition that cannot be read is said on the
  // graph (it was silent, and the graph a plain chain).
  let pkgError = "";
  const pkg = second?.kind === "rpc" ? await requestPlan(deps, second).catch((err: unknown) => void (pkgError = errorText(err))) : undefined;
  const model = dagModel(detail, pkg, pkgError);
  return "error" in model ? { phase: "error", message: model.error } : { phase: "ready", content: { kind: "dag", model } };
}

/** A durable job: `get_job`, then its traces (a failed traces read leaves
 * the attempts on screen and says so). */
async function readJob(deps: ReadDeps, jobId: string, plan: Extract<LoadPlan, { kind: "rpc" }>): Promise<ViewerLoad> {
  const reply = await requestPlan(deps, plan);
  const second = tracesPlan(jobId);
  // A job of this session has no traces: nothing is asked for it.
  const traces = second.kind === "rpc" && !isSessionJobReply(reply) ? await requestPlan(deps, second).catch(() => undefined) : undefined;
  const content = jobContent(jobId, reply, traces, deps.host.runtime.jobRow?.(jobId), deps.host.utcOffsetMin?.());
  return "error" in content ? { phase: "error", message: content.error } : { phase: "ready", content };
}

async function readRpc(deps: ReadDeps, target: ViewerTarget, plan: Extract<LoadPlan, { kind: "rpc" }>): Promise<ViewerLoad> {
  if (target.kind === "dag") return readDag(deps, plan);
  if (target.kind === "job") return readJob(deps, target.jobId, plan);
  const content = replyContent(target, await requestPlan(deps, plan));
  return "error" in content ? { phase: "error", message: content.error } : { phase: "ready", content };
}

/** The directory to read in, and what the viewer says when that is not
 * known to be the session's (2026-12-25). */
async function readRoot(deps: ReadDeps): Promise<{ root: string; said: { note?: string } }> {
  const found = (await deps.host.workspaceRoot?.()) ?? process.cwd();
  if (typeof found === "string") return { root: found, said: {} };
  return { root: found.root, said: found.why === undefined ? {} : { note: launchNote(found) } };
}

/** The working tree's change of one path against HEAD (audit D1). */
async function readGitLoad(deps: ReadDeps, path: string): Promise<ViewerLoad> {
  const { root, said } = await readRoot(deps);
  const diffText = await (deps.host.readGit ?? readGitDiff)(root, path);
  return { phase: "ready", content: { kind: "diff", path, diffText }, ...said };
}

/** What a target that reads nothing loads: its rows are live. */
const LIVE_LOAD: ViewerLoad = { phase: "ready", content: { kind: "text", text: "" } };

async function readFileLoad(deps: ReadDeps, path: string): Promise<ViewerLoad> {
  const { root, said } = await readRoot(deps);
  const read = await deps.readFile(root, path);
  if (read.ok) return { phase: "ready", content: { kind: "text", text: truncatedNote(read) }, ...said };
  return { phase: "error", message: said.note === undefined ? read.reason : `${read.reason} (${said.note})` };
}

function readBlock(deps: ReadDeps, blockId: string): ViewerLoad {
  const body = blockById(deps.host.runtime.view(), blockId)?.body;
  return typeof body === "string" ? { phase: "ready", content: { kind: "text", text: body } } : { phase: "error", message: BLOCK_GONE };
}

/** The runtime as the team reads need it, with the console's time zone. */
function teamPort(host: ViewerHost): TeamReadPort {
  const rt = host.runtime;
  return {
    request: (method, params, timeoutMs) => rt.request(method, params, timeoutMs),
    teamEvents: (id) => rt.teamEvents?.(id) ?? [],
    planEvents: (id) => rt.planEvents?.(id) ?? [],
    taskSources: () => rt.taskSources?.() ?? {},
    utcOffsetMin: () => host.utcOffsetMin?.(),
  };
}

/** The readers of the kinds that are not one plan of `loadPlan`: a
 * sub-agent, the side questions, a team-up, a loop, a plan run. */
function readOwn(deps: ReadDeps, target: ViewerTarget): Promise<ViewerLoad> | undefined {
  if (target.kind === "btw") return Promise.resolve({ phase: "ready", content: { kind: "btw", asked: deps.asked?.() ?? [] } });
  const rt = deps.host.runtime;
  const agentPage = rt.agentPage === undefined ? {} : { agentPage: (id: string, after: number, limit: number) => (rt.agentPage as NonNullable<ViewerRuntime["agentPage"]>)(id, after, limit) };
  const agent = readAgentTarget({ ...agentPage, taskTitle: (id) => tableGet(rt.view().tasks, id)?.title ?? "" }, target);
  return agent ?? readTeamTarget({ ...teamPort(deps.host) }, target);
}

/** One read of `target`; never rejects. A citation that cannot be read
 * shows the preview its row carried, when it has one (Ci3). */
export async function readTarget(deps: ReadDeps, target: ViewerTarget): Promise<ViewerLoad> {
  const load = await readOnce(deps, target);
  const preview = load.phase === "error" ? citationPreview(target, load.message) : undefined;
  return preview === undefined ? load : { phase: "ready", content: preview };
}

async function readOnce(deps: ReadDeps, target: ViewerTarget): Promise<ViewerLoad> {
  try {
    // 2026-12-24: a team-up, a loop and a plan run are read by their own module.
    const own = readOwn(deps, target);
    if (own !== undefined) return await own;
    const plan = loadPlan(target);
    if (plan.kind === "file") return await readFileLoad(deps, plan.path);
    if (plan.kind === "block") return readBlock(deps, plan.blockId);
    if (plan.kind === "live") return LIVE_LOAD;
    if (plan.kind === "git") return await readGitLoad(deps, plan.path);
    return await readRpc(deps, target, plan);
  } catch (err) {
    return { phase: "error", message: errorText(err) };
  }
}

/** What a read that answered shows (2026-12-25): one that failed over
 * content keeps the content, marked stale with the reason, so a live view
 * is not lost to one timeout and the poll asks again. */
export function nextLoad(before: ViewerLoad, load: ViewerLoad): ViewerLoad {
  return load.phase === "error" && before.phase === "ready" ? { ...before, stale: load.message } : load;
}

export function createViewerController(host: ViewerHost): ViewerController {
  const [state, setState] = createSignal<ViewerState | null>(null);
  const deps: ReadDeps = { host, readFile: host.readFile ?? ((root, path) => readWorkspaceFile(root, path)), asked: () => questions.list() };
  const rt = host.runtime;
  let reads = 0;
  /** The latest read has not answered yet. */
  let inFlight = false;
  /** The session the viewer was opened in ("" before the first snapshot). */
  let openedIn = "";

  /** Read `target`; a reply for a target no longer shown is dropped. */
  const read = (target: ViewerTarget): void => {
    const mine = ++reads;
    inFlight = true;
    void readTarget(deps, target).then((load) => {
      if (mine !== reads) return;
      inFlight = false;
      setState((now) => (now && now.target === target ? { ...now, load: nextLoad(now.load, load) } : now));
    });
  };
  /** A run the session's Tasks list as not ended. */
  const runLive = (executionId: string): boolean => {
    const task = tableGet(rt.view().tasks, taskIds.workflow(executionId));
    return task !== undefined && !taskEnded(task.state);
  };
  /** `back`: the viewer `target` is opened from (a verb's `open`); Esc goes
   * back to it. A log opens at its tail; a run's log only while the run
   * lives (an ended run's log is read from its first line). */
  const open = (target: ViewerTarget, back?: ViewerState, zoom?: boolean): void => {
    openedIn = rt.sessionId;
    const follow = target.kind === "log" || (target.kind === "runlog" && runLive(target.executionId));
    setState({ target, load: { phase: "loading" }, scroll: 0, follow, ...(back === undefined ? {} : { back }), ...(zoom === undefined ? {} : { zoom }) });
    read(target);
  };
  const close = (): void => {
    reads += 1;
    inFlight = false;
    setState(null);
  };
  // Review 2026-11-27: a viewer belongs to the session it was opened in. A
  // switch (`load_session`) closes it; the first snapshot after "" does not.
  createComputed(() => {
    host.version();
    if (state() === null || rt.sessionId === openedIn) return;
    if (openedIn === "") openedIn = rt.sessionId;
    else close();
  });
  const reload = (): void => {
    const now = state();
    if (now) read(now.target);
  };

  const openArtifact = (artifactId: string): boolean => {
    const artifact = tableGet(rt.view().artifacts, artifactId);
    const target = artifact ? artifactTarget(artifact) : { refused: UNKNOWN_ARTIFACT };
    if ("refused" in target) {
      host.toast(target.refused);
      return false;
    }
    open(target);
    return true;
  };

  const openTask = (view: string, taskId: string): boolean => {
    const task = tableGet(rt.view().tasks, taskId);
    const target = task ? taskTarget(task, view) : undefined;
    if (target) open(target);
    return target !== undefined;
  };

  const openDetail = (taskId: string): boolean => {
    const task = tableGet(rt.view().tasks, taskId);
    const target = task ? detailTarget(task) : undefined;
    if (target) open(target);
    return target !== undefined;
  };

  const openWork = (kind: "team" | "loop" | "planrun", id: string, title?: string): void => {
    const base = { sid: rt.sessionId, title: title ?? id };
    if (kind === "team") return open({ kind, ...base, teamId: id });
    if (kind === "loop") return open({ kind, ...base, loopId: id });
    open({ kind, ...base, runId: id });
  };

  const openRun = (executionId: string, title?: string): void => {
    // `/job <id>` (2026-12-24): the command lane routes it as a graph of
    // `job:<id>` (`commands/sinks.ts`), and the job viewer opens; until then
    // it opened the classic job overlay.
    if (executionId.startsWith(JOB_PREFIX)) return openJob(executionId.slice(JOB_PREFIX.length));
    const pick = pickRun(rt.view(), executionId);
    if ("toast" in pick) return host.toast(pick.toast);
    if (pick.note !== undefined) host.toast(pick.note);
    open({ kind: "dag", sid: rt.sessionId, title: title ?? pick.title ?? `run ${pick.id}`, executionId: pick.id });
  };
  const openJob = (jobId: string): void => {
    if (jobId === "") return host.toast("name a job: /job <id>");
    open({ kind: "job", sid: rt.sessionId, title: `job ${jobId}`, jobId });
  };

  /** The side questions' page: opened by `/btw`, on its newest question. */
  const questions = createSideQuestions({
    ...(host.online?.() === false ? {} : { request: (method: string, params: Record<string, unknown>, timeoutMs: number) => rt.request(method, params, timeoutMs) }),
    sessionId: () => rt.sessionId,
    show: () => open({ kind: "btw", sid: rt.sessionId, title: "side questions" }, undefined, state()?.zoom),
    changed: () => {
      const shown = state()?.target.kind === "btw";
      if (shown) reload();
      return shown;
    },
    toast: (text) => host.toast(text),
  });
  const fromPage = (run: () => void): void => {
    const before = state();
    run();
    const now = state();
    if (now === null || now === before) return host.openPages?.();
    setState({ ...now, origin: "page" });
  };

  const terminal = createTerminalController({
    state,
    open,
    close,
    sessionId: () => rt.sessionId,
    toast: (text) => host.toast(text),
    relay: (text) => host.relay?.(text) ?? false,
    focused: () => host.focused?.() ?? true,
    ...(host.newShellSession === undefined ? {} : { newSession: host.newShellSession }),
  });
  const signals: ViewerSignals = { state, setState, close, reload, reading: () => inFlight, open, runLive, openTask, terminal, clearAsked: () => questions.clear() };
  return { state, open, openArtifact, openTask, openDetail, openWork, openRun, fromPage, sideQuestion: (question) => void questions.ask(question), close, reload, wrap: (inner) => wrapSide(inner, host, signals), terminal };
}

/** `openRun("job:<id>")` opens that job's viewer. */
export const JOB_PREFIX = "job:";

/** The status words a run or a job ends under (`stepState`: done, failed,
 * stopped, blocked). An empty word is not read again: nothing says it moves. */
function liveWord(status: string): boolean {
  const state = stepState(status);
  return status !== "" && (state === "running" || state === "waiting" || state === "needsYou");
}

/** The toast of an answered verb: its words, or what the reply says. */
function doneText(done: string | ((reply: unknown) => string), reply: unknown): string {
  return typeof done === "string" ? done : done(reply);
}

/** What the viewer reads again on the tick: a log that follows its tail; a
 * run's graph or a durable job while the last read says it has not ended
 * (2026-12-04, D2). The graph keeps its scroll: following a run is not
 * pinning its tail. */
export function followed(state: ViewerState, runLive: (executionId: string) => boolean = () => false): boolean {
  if (state.target.kind === "log") return state.follow;
  // 2026-12-24: a run's log follows its tail while the run lives (WJ-02).
  if (state.target.kind === "runlog") return state.follow && runLive(state.target.executionId);
  return state.load.phase === "ready" && liveContent(state.load.content);
}

/** A running sub-agent: its facts, and the last page of its events (a full
 * page behind it does not change). */
function agentLive(content: Extract<ViewerContent, { kind: "agent" | "agentlog" }>): boolean {
  return content.kind === "agent" ? agentRunning(content.agent.status) : content.log.live && content.log.next === null;
}

/** Content that still changes on the server. */
function liveContent(content: ViewerContent): boolean {
  // ADR-123 slice 5e: an ended run is still read while an endpoint of it
  // holds its own window or waits for its release.
  if (content.kind === "dag") return liveWord(content.model.status) || content.model.serving?.live === true;
  // 2026-12-24: traces are read again while a row has not ended (WJ-01).
  if (content.kind === "traces") return tracesLive(content.traces);
  if (content.kind === "agent" || content.kind === "agentlog") return agentLive(content);
  // 2026-12-24 (audit TEAM-7): a team-up, a loop and a plan run that still move.
  if (teamFollowed(content)) return true;
  return content.kind === "job" && liveWord(content.job.status);
}

interface ViewerSignals {
  state: Accessor<ViewerState | null>;
  setState: (next: ViewerState | null) => void;
  close: () => void;
  reload: () => void;
  /** A read is on its way: a poll waits for it. */
  reading: () => boolean;
  /** Show another thing in the viewer's place (a verb's `open`); `back`
   * is what Esc returns to. */
  open: (target: ViewerTarget, back?: ViewerState, zoom?: boolean) => void;
  /** A run the session's Tasks list as not ended. */
  runLive: (executionId: string) => boolean;
  /** The Tasks verb hook: true when the verb opened a viewer. */
  openTask: (view: string, taskId: string) => boolean;
  terminal: TerminalController;
  /** Forget this session's side questions. */
  clearAsked: () => void;
}

interface Shown {
  frame: SideFrame;
  /** The viewer's window; null when the viewer is not drawn. */
  window: ViewerWindow | null;
}

function wrapSide(inner: SideController, host: ViewerHost, viewer: ViewerSignals): SideController {
  /** The viewer is drawn and has the keys: open, and the list is not. */
  const active = (): boolean => viewer.state() !== null && !inner.hasKeys();

  /** The viewer has a column beside the Thread at this width, so Enter
   * switches between that column and the whole page. */
  const zoomable = (): boolean => host.width() >= PAGE_BELOW;
  /** The Tasks rows above the viewer, drawn at the viewer's column width
   * (the list does not have the keys here: no focus bar). */
  const tasksAbove = (base: SideFrame, place: ViewerPlacement, options: ReturnType<typeof activeGlyphOptions> & { spinnerFrame?: number }): Row[] =>
    panelRows({
      ...options,
      sections: base.sections,
      scope: base.scope,
      cursor: -1,
      filter: inner.side().list.filter,
      mode: "dock",
      width: place.sideWidth,
      height: place.tasksRows,
      start: base.start,
      now: host.now?.() ?? Date.now(),
      utcOffsetMin: host.utcOffsetMin?.(),
    });
  /** The Tasks list with the keys, over a viewer that sits in a column:
   * drawn at the viewer's width, so the column does not jump when Ctrl+T
   * and Esc pass the keys between the two. */
  const listOver = (base: SideFrame, now: ViewerState): SideFrame => {
    const mode = base.placement.mode;
    const cols = viewerCols(host.width());
    if (now.zoom === true || mode === "none" || mode === "page" || cols === base.placement.sideWidth) return base;
    const options = { spinnerFrame: host.spinnerFrame?.(), ...activeGlyphOptions() };
    const side = inner.side();
    const panel = panelRows({
      ...options,
      sections: base.sections,
      scope: base.scope,
      cursor: cursorIndex(side.list, base.rows),
      filter: side.list.filter,
      mode,
      width: cols,
      height: base.panel.length,
      start: base.start,
      now: host.now?.() ?? Date.now(),
      utcOffsetMin: host.utcOffsetMin?.(),
    });
    return { ...base, placement: { mode, sideWidth: cols, threadWidth: host.width() - cols }, panel };
  };
  /** `2 of 5` in a citation's head: where it is in its turn. */
  const placeText = (now: ViewerState): string => {
    const steps = citationSteps(host.runtime.view(), now.target);
    return steps === undefined ? "" : `${steps.at} of ${steps.of}`;
  };
  const shown = createMemo((): Shown => {
    host.version();
    const base = inner.frame();
    const now = viewer.state();
    if (now === null) return { frame: base, window: null };
    if (inner.hasKeys()) return { frame: listOver(base, now), window: null };
    const width = host.width();
    const zoom = now.zoom === true;
    const region = sideHeight(width < PAGE_BELOW || zoom ? "page" : "drawer", host.height());
    const place = viewerPlacement(width, region, base.placement.mode === "dock", zoom);
    // Lane UX-S7: the ASCII state set and the static running mark, when set.
    const options = { spinnerFrame: host.spinnerFrame?.(), ...activeGlyphOptions() };
    const clock = { now: host.now?.() ?? Date.now(), utcOffsetMin: host.utcOffsetMin?.() };
    const frameInput = { ...options, ...clock, width: place.sideWidth, height: place.viewerRows, border: place.mode !== "page", place: placeText(now) };
    // The terminal draws its own rows (live, with its prompt row).
    const window = viewer.terminal.frame(now, frameInput) ?? viewerFrame(now, frameInput);
    const panel = place.mode === "below" ? [...tasksAbove(base, place, options), ...window.rows] : window.rows;
    const placement = { mode: SIDE_MODE[place.mode], sideWidth: place.sideWidth, threadWidth: place.threadWidth };
    return { frame: { ...base, placement, panel }, window };
  });
  const viewerChord = (chord: string): void => {
    if (chord === "ctrl+t") return void inner.globalKey("ctrl+t");
    if (chord === "ctrl+g") {
      viewer.close();
      return void inner.globalKey("ctrl+g");
    }
    // The terminal's own chords while it is not typing: its scrollback,
    // Ctrl+], the answer to its question (2026-12-24).
    if (viewer.state()?.menu === undefined && viewer.terminal.chord(chord)) return;
    contentChord(chord);
  };
  /** The verbs the open menu was made of: its choice means what it said
   * when it opened, whatever a read under it brought (2026-12-25). */
  let menuVerbs: readonly ViewerVerb[] = [];
  const contentChord = (chord: string): void => {
    const now = viewer.state();
    const window = shown().window;
    if (!now || !window) return;
    const verbs = viewerVerbs(now, { zoomable: zoomable(), steps: citationSteps(host.runtime.view(), now.target) });
    const result = viewerKey(now, chord, { page: window.page, lines: window.lines, top: window.top, items: window.items, zoomable: zoomable(), verbs, verbsTitle: verbsTitle(now.target) });
    if (result.state === null) return viewer.close();
    if (now.menu === undefined && result.state.menu !== undefined) menuVerbs = verbs;
    if (result.state !== now) viewer.setState(result.state);
    if (result.effect !== undefined) keyEffect(result.state, verbs, result.effect);
  };

  /** What a key of the viewer asks beyond its new state. */
  const keyEffect = (now: ViewerState, verbs: readonly ViewerVerb[], effect: "reload" | "back" | { verb: string }): void => {
    if (effect === "reload") return viewer.reload();
    if (effect === "back") return goBack(now);
    chooseVerb(now, verbs, effect.verb);
  };

  /** Esc in a viewer opened from another: that one again, as it was left;
   * read again when it is one that follows (a live run's graph), or was
   * left before its first read answered (that reply was dropped). From the
   * Tasks list or a page: that surface, with its cursor and its filter. */
  const goBack = (now: ViewerState): void => {
    const previous = now.back;
    if (previous === undefined) {
      viewer.close();
      if (now.origin === "tasks") inner.globalKey("ctrl+t");
      if (now.origin === "page") host.openPages?.();
      return;
    }
    viewer.setState(previous);
    if (previous.load.phase === "loading" || followed(previous, viewer.runLive)) viewer.reload();
  };

  /** A verb chosen in the viewer's menu (`verbs.ts`): run, or asked about
   * first in a second menu when it cannot be taken back. One the content
   * no longer offers (another gate waits by now) is not run: `offered` are
   * the verbs of what is shown now. */
  const chooseVerb = (now: ViewerState, offered: readonly ViewerVerb[], id: string): void => {
    if (id === KEEP_ID) return;
    const chosen = offered.some((verb) => verb.id === answeredVerb(id).id) ? chosenVerb(menuVerbs, id) : undefined;
    if (chosen === undefined) return host.toast(THAT_CHANGED);
    if ("run" in chosen) return VERB_RUNS[chosen.run.run.kind](chosen.run.run as never);
    const menu = openMenu(chosen.ask.title, chosen.ask.verbs);
    if (menu !== null) viewer.setState({ ...now, menu });
  };
  /** A verb's RPC. Its reply belongs to the viewer it was run in: a `fold`
   * or a `reload` is dropped when another thing is shown by then. */
  const runRpc = (run: Extract<ViewerVerbRun, { kind: "rpc" }>): void => {
    const target = viewer.state()?.target;
    if (run.started !== undefined) host.toast(run.started);
    void host.runtime.request(run.method, { ...run.params }, run.timeoutMs ?? VIEW_TIMEOUT_MS).then(
      (reply) => {
        // 2026-12-24 (audit TEAM-10): the toast is what the server answered.
        host.toast(run.said?.(reply) ?? doneText(run.done, reply));
        const now = viewer.state();
        if (!now || now.target !== target) return;
        if (run.fold !== undefined && now.load.phase === "ready") viewer.setState({ ...now, load: { ...now.load, content: run.fold(now.load.content, reply) } });
        if (run.reload === true) viewer.reload();
        if (run.session === true) openReplySession(reply);
      },
      (err: unknown) => host.toast(errorText(err)),
    );
  };
  /** TEAM-8: the session a reply names becomes the session on screen. */
  const openReplySession = (reply: unknown): void => {
    const id = typeof reply === "object" && reply !== null ? (reply as { session_id?: unknown }).session_id : undefined;
    if (typeof id === "string" && id !== "") host.openSession?.(id);
  };
  const VERB_RUNS: { readonly [K in ViewerVerbRun["kind"]]: (run: Extract<ViewerVerbRun, { kind: K }>) => void } = {
    zoom: () => {
      const now = viewer.state();
      if (now) viewer.setState({ ...now, zoom: now.zoom !== true });
    },
    reload: () => viewer.reload(),
    copy: (run) => {
      host.copy?.(run.text);
      host.toast(host.copy ? run.done : "no clipboard here");
    },
    open: (run) => {
      // Esc in the opened viewer comes back to this one, as it is now.
      const now = viewer.state();
      if (!now) return viewer.open(run.target);
      const { menu: _menu, ...here } = now;
      viewer.open(run.target, here);
    },
    show: (run) => {
      const now = viewer.state();
      viewer.open(run.target, now?.back, now?.zoom);
    },
    thread: (run) => {
      viewer.close();
      inner.openTask(host.runtime.sessionId, run.taskId);
    },
    clearAsked: () => {
      viewer.clearAsked();
      viewer.close();
    },
    command: (run) => host.runCommand?.(run.line),
    rpc: runRpc,
  };

  /** A key of the Tasks list or its menu. A verb that opened a viewer
   * (`open DAG`, `logs`) also closes the list, so the viewer is drawn and
   * has the keys (review 2026-11-27: it waited behind the list). */
  const listChord = (chord: string): void => {
    const before = viewer.state()?.target;
    if (runLogChosen(chord)) return;
    inner.key(chord);
    const after = viewer.state()?.target;
    if (after !== undefined && after !== before) fromTasks();
    if (after !== undefined && after !== before && inner.hasKeys() && inner.side().menu === null) inner.key("ctrl+t");
  };

  /** The viewer on screen was opened from the list: Esc goes back there. */
  const fromTasks = (): void => {
    const now = viewer.state();
    if (now !== null) viewer.setState({ ...now, origin: "tasks" });
  };

  /** WJ-02 (2026-12-24): `logs` chosen in the menu of a run's or a step's
   * Task is the run's log viewer. The list (`tasks/side.ts`) enters the
   * Task's child Thread for every `logs` but a job's, and that Thread is
   * empty for a run; so the choice is taken here first: the menu closes
   * (Esc) and the viewer opens. True when it did. */
  const runLogChosen = (chord: string): boolean => {
    const side = inner.side();
    const at = side.menuTask;
    if (side.menu === null || !at || at.sid !== host.runtime.sessionId || menuKey(side.menu, chord).run !== "logs") return false;
    const task = tableGet(host.runtime.view().tasks, at.taskId);
    if (task?.kind !== "workflow" && task?.kind !== "step") return false;
    inner.key("escape");
    if (!viewer.openTask("logs", at.taskId)) return false;
    fromTasks();
    if (inner.hasKeys()) inner.key("ctrl+t");
    return true;
  };

  /** A followed log, and a live graph or job, is read again every few
   * seconds, never over a read on its way. */
  const poll = (seconds: number): void => {
    const now = viewer.state();
    if (!now || viewer.reading() || (host.runtime.status ?? "up") !== "up") return;
    const beat = seconds % LOG_POLL_SECONDS === 0;
    if (behind(now, beat) || (beat && followed(now, viewer.runLive))) viewer.reload();
  };
  /** 2026-12-24 (audit TEAM-2): a team-up or a plan run whose events moved
   * on is read again now, whether or not its last status said it runs; on
   * the beat alone after a read that failed. */
  const behind = (now: ViewerState, beat: boolean): boolean =>
    now.load.phase === "ready" && (beat || now.load.stale === undefined) && teamBehind(now.target, now.load.content, teamPort(host));

  return {
    ...inner,
    frame: () => shown().frame,
    hasKeys: () => inner.hasKeys() || active(),
    key: (chord) => (inner.hasKeys() ? listChord(chord) : viewerChord(chord)),
    escape: () => {
      const now = viewer.state();
      if (now === null) return inner.escape();
      // Esc closes the open verb menu first, then goes back to the viewer
      // this one was opened from (2026-12-24), then closes the viewer.
      if ((now.menu || now.back) && !inner.hasKeys()) viewerChord("escape");
      else viewer.close();
      return true;
    },
    ui: () => (active() ? { ...inner.ui(), keys: viewer.terminal.footerKeys(viewer.state()) ?? viewerFooterKeys(viewer.state(), zoomable()) } : inner.ui()),
    screen: (base: ScreenInput): Screen => {
      const { frame, window } = shown();
      const now = viewer.state();
      if (!window || !now) return inner.screen(base);
      if (frame.placement.mode !== "page") return shellScreen(base, inner.side(), frame);
      const prompt = viewer.terminal.promptText(now);
      if (prompt !== null) return shellPageScreen(paneBase(base), window.rows, inputChrome(base), base.width, viewer.terminal.footerKeys(now) ?? [], prompt);
      return viewerPageScreen(paneBase(base), window.rows, now, inputChrome(base), base.width, zoomable());
    },
    tick: (seconds) => {
      inner.tick(seconds);
      poll(seconds);
    },
  };
}
