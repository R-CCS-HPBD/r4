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
 * **Where it is drawn** (`viewerPlacement`): a page under 120 columns, the
 * drawer from 120, below Tasks in the dock's column from 160. While the
 * Tasks list has the keys the list is drawn as before and the viewer waits.
 */

import { type Accessor, createComputed, createMemo, createSignal } from "solid-js";
import { formatBytes } from "../../../../r4-console-core/src/render/index";
import { activeGlyphOptions } from "../settings/active";
import type { ScreenInput, Screen } from "../state/screen";
import type { SideController } from "../tasks/controller";
import { type SideFrame, sideHeight } from "../tasks/side";
import { inputChrome, paneBase, shellScreen } from "../tasks/side-screen";
import { PAGE_BELOW, type SideMode } from "../tasks/types";
import { blockById, type SessionView } from "../../../../r4-console-core/src/view/index";
import { tableGet } from "../../../../r4-console-core/src/view/state";
import { dagModel } from "./dag-model";
import { FILE_MAX_BYTES, type FileRead, readWorkspaceFile } from "./file-source";
import { type ViewerWindow, viewerFooterKeys, viewerFrame, viewerPageScreen } from "./frame";
import { viewerKey } from "./keys";
import { viewerPlacement } from "./placement";
import { pickRun } from "./run-pick";
import { artifactTarget, errorText, jobContent, loadPlan, packagePlan, replyContent, taskTarget, tracesPlan } from "./targets";
import { stepState } from "./dag-model";
import type { LoadPlan, ViewerLoad, ViewerMode, ViewerState, ViewerTarget } from "./types";

/** What the viewers need of the session runtime (`state/runtime.ts`). */
export interface ViewerRuntime {
  readonly sessionId: string;
  view(): SessionView;
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
}

export interface ViewerHost {
  runtime: ViewerRuntime;
  toast(text: string): void;
  width: Accessor<number>;
  height: Accessor<number>;
  /** Changes with the runtime's view. */
  version: Accessor<number>;
  spinnerFrame?: Accessor<number>;
  /** The workspace a file artifact is read from; default the process's cwd. */
  workspaceRoot?: () => string;
  /** Default `readWorkspaceFile`. */
  readFile?: (root: string, path: string) => Promise<FileRead>;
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
  /** The DAG of a workflow run (I11, 2026-12-04): `""` or `latest` is the
   * newest live run of the session's Tasks, else the newest; an id is a
   * tracked run by exact id or unique prefix (an ambiguous prefix, or no run
   * at all, is a toast); an id never tracked is read as typed. */
  openRun(executionId: string, title?: string): void;
  close(): void;
  /** Read the content again (F5; a followed log every few seconds). */
  reload(): void;
  /** Lane UX-S4's side controller with the viewer in its region and keys. */
  wrap(inner: SideController): SideController;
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
}

async function requestPlan(deps: ReadDeps, plan: Extract<LoadPlan, { kind: "rpc" }>): Promise<unknown> {
  return deps.host.runtime.request(plan.method, { ...plan.params }, plan.timeoutMs);
}

async function readDag(deps: ReadDeps, plan: Extract<LoadPlan, { kind: "rpc" }>): Promise<ViewerLoad> {
  const detail = await requestPlan(deps, plan);
  const second = packagePlan(detail);
  const pkg = second?.kind === "rpc" ? await requestPlan(deps, second).catch(() => undefined) : undefined;
  const model = dagModel(detail, pkg);
  return "error" in model ? { phase: "error", message: model.error } : { phase: "ready", content: { kind: "dag", model } };
}

/** A durable job: `get_job`, then its traces (a failed traces read leaves
 * the attempts on screen and says so). */
async function readJob(deps: ReadDeps, jobId: string, plan: Extract<LoadPlan, { kind: "rpc" }>): Promise<ViewerLoad> {
  const reply = await requestPlan(deps, plan);
  const second = tracesPlan(jobId);
  const traces = second.kind === "rpc" ? await requestPlan(deps, second).catch(() => undefined) : undefined;
  const content = jobContent(jobId, reply, traces);
  return "error" in content ? { phase: "error", message: content.error } : { phase: "ready", content };
}

async function readRpc(deps: ReadDeps, target: ViewerTarget, plan: Extract<LoadPlan, { kind: "rpc" }>): Promise<ViewerLoad> {
  if (target.kind === "dag") return readDag(deps, plan);
  if (target.kind === "job") return readJob(deps, target.jobId, plan);
  const content = replyContent(target, await requestPlan(deps, plan));
  return "error" in content ? { phase: "error", message: content.error } : { phase: "ready", content };
}

async function readFileLoad(deps: ReadDeps, path: string): Promise<ViewerLoad> {
  const root = deps.host.workspaceRoot?.() ?? process.cwd();
  const read = await deps.readFile(root, path);
  return read.ok ? { phase: "ready", content: { kind: "text", text: truncatedNote(read) } } : { phase: "error", message: read.reason };
}

function readBlock(deps: ReadDeps, blockId: string): ViewerLoad {
  const body = blockById(deps.host.runtime.view(), blockId)?.body;
  return typeof body === "string" ? { phase: "ready", content: { kind: "text", text: body } } : { phase: "error", message: BLOCK_GONE };
}

/** One read of `target`; never rejects. */
export async function readTarget(deps: ReadDeps, target: ViewerTarget): Promise<ViewerLoad> {
  try {
    const plan = loadPlan(target);
    if (plan.kind === "file") return await readFileLoad(deps, plan.path);
    if (plan.kind === "block") return readBlock(deps, plan.blockId);
    return await readRpc(deps, target, plan);
  } catch (err) {
    return { phase: "error", message: errorText(err) };
  }
}

export function createViewerController(host: ViewerHost): ViewerController {
  const [state, setState] = createSignal<ViewerState | null>(null);
  const deps: ReadDeps = { host, readFile: host.readFile ?? ((root, path) => readWorkspaceFile(root, path)) };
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
      setState((now) => (now && now.target === target ? { ...now, load } : now));
    });
  };
  const open = (target: ViewerTarget): void => {
    openedIn = rt.sessionId;
    setState({ target, load: { phase: "loading" }, scroll: 0, follow: target.kind === "log" });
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

  const openRun = (executionId: string, title?: string): void => {
    const pick = pickRun(rt.view(), executionId);
    if ("toast" in pick) return host.toast(pick.toast);
    open({ kind: "dag", sid: rt.sessionId, title: title ?? pick.title ?? `run ${pick.id}`, executionId: pick.id });
  };

  const signals: ViewerSignals = { state, setState, close, reload, reading: () => inFlight };
  return { state, open, openArtifact, openTask, openRun, close, reload, wrap: (inner) => wrapSide(inner, host, signals) };
}

/** The status words a run or a job ends under (`stepState`: done, failed,
 * stopped, blocked). An empty word is not read again: nothing says it moves. */
function liveWord(status: string): boolean {
  const state = stepState(status);
  return status !== "" && (state === "running" || state === "waiting" || state === "needsYou");
}

/** What the viewer reads again on the tick: a log that follows its tail; a
 * run's graph or a durable job while the last read says it has not ended
 * (2026-12-04, D2). The graph keeps its scroll: following a run is not
 * pinning its tail. */
export function followed(state: ViewerState): boolean {
  if (state.target.kind === "log") return state.follow;
  const load = state.load;
  if (load.phase !== "ready") return false;
  // ADR-123 slice 5e: an ended run is still read while an endpoint of it
  // holds its own window or waits for its release.
  if (load.content.kind === "dag") return liveWord(load.content.model.status) || load.content.model.serving?.live === true;
  return load.content.kind === "job" && liveWord(load.content.job.status);
}

interface ViewerSignals {
  state: Accessor<ViewerState | null>;
  setState: (next: ViewerState | null) => void;
  close: () => void;
  reload: () => void;
  /** A read is on its way: a poll waits for it. */
  reading: () => boolean;
}

interface Shown {
  frame: SideFrame;
  /** The viewer's window; null when the viewer is not drawn. */
  window: ViewerWindow | null;
}

function wrapSide(inner: SideController, host: ViewerHost, viewer: ViewerSignals): SideController {
  /** The viewer is drawn and has the keys: open, and the list is not. */
  const active = (): boolean => viewer.state() !== null && !inner.hasKeys();

  const shown = createMemo((): Shown => {
    host.version();
    const base = inner.frame();
    const now = viewer.state();
    if (now === null || inner.hasKeys()) return { frame: base, window: null };
    const width = host.width();
    const region = sideHeight(width < PAGE_BELOW ? "page" : "drawer", host.height());
    const place = viewerPlacement(width, region, base.placement.mode === "dock");
    // Lane UX-S7: the ASCII state set and the static running mark, when set.
    const options = { spinnerFrame: host.spinnerFrame?.(), ...activeGlyphOptions() };
    const window = viewerFrame(now, { ...options, width: place.sideWidth, height: place.viewerRows, border: place.mode !== "page" });
    const panel = place.mode === "below" ? [...base.panel.slice(0, place.tasksRows), ...window.rows] : window.rows;
    const placement = { mode: SIDE_MODE[place.mode], sideWidth: place.sideWidth, threadWidth: place.threadWidth };
    return { frame: { ...base, placement, panel }, window };
  });

  const viewerChord = (chord: string): void => {
    if (chord === "ctrl+t") return void inner.globalKey("ctrl+t");
    if (chord === "ctrl+g") {
      viewer.close();
      return void inner.globalKey("ctrl+g");
    }
    const now = viewer.state();
    const window = shown().window;
    if (!now || !window) return;
    const result = viewerKey(now, chord, { page: window.page, lines: window.lines });
    if (result.state === null) return viewer.close();
    if (result.state !== now) viewer.setState(result.state);
    if (result.effect === "reload") viewer.reload();
  };

  /** A key of the Tasks list or its menu. A verb that opened a viewer
   * (`open DAG`, `logs`) also closes the list, so the viewer is drawn and
   * has the keys (review 2026-11-27: it waited behind the list). */
  const listChord = (chord: string): void => {
    const before = viewer.state()?.target;
    inner.key(chord);
    const after = viewer.state()?.target;
    if (after !== undefined && after !== before && inner.hasKeys() && inner.side().menu === null) inner.key("ctrl+t");
  };

  /** A followed log, and a live graph or job, is read again every few
   * seconds, never over a read on its way. */
  const poll = (seconds: number): void => {
    const now = viewer.state();
    if (!now || !followed(now) || viewer.reading()) return;
    if (seconds % LOG_POLL_SECONDS === 0) viewer.reload();
  };

  return {
    ...inner,
    frame: () => shown().frame,
    hasKeys: () => inner.hasKeys() || active(),
    key: (chord) => (inner.hasKeys() ? listChord(chord) : viewerChord(chord)),
    escape: () => {
      if (viewer.state() === null) return inner.escape();
      viewer.close();
      return true;
    },
    ui: () => (active() ? { ...inner.ui(), keys: viewerFooterKeys(viewer.state()) } : inner.ui()),
    screen: (base: ScreenInput): Screen => {
      const { frame, window } = shown();
      const now = viewer.state();
      if (!window || !now) return inner.screen(base);
      if (frame.placement.mode === "page") return viewerPageScreen(paneBase(base), window.rows, now, inputChrome(base), base.width);
      return shellScreen(base, inner.side(), frame);
    },
    tick: (seconds) => {
      inner.tick(seconds);
      poll(seconds);
    },
  };
}
