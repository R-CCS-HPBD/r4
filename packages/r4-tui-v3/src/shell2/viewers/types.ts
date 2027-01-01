/**
 * The seam of lane UX-S6b (UI overhaul plan 2026-11-24, sections 2.2, 2.4
 * and 2.6): the Artifact viewers (file, diff, DAG, log, terminal, citation)
 * and where they sit (a page under 120 columns, the drawer from 120, below
 * Tasks in the same column from 160). Types and constants only; every module
 * of `viewers/` but `controller.ts` and `file-source.ts` is pure and is
 * written against this file.
 *
 * | Module | Exports | Owner |
 * |---|---|---|
 * | `clean.ts` | `cleanText`, `terminalText` | lane (security: what reaches the terminal) |
 * | `wrap.ts` | `wrapColumns`, `splitColumns` | lane |
 * | `file-source.ts` | `readWorkspaceFile` | lane (security: confinement to the workspace) |
 * | `render-text.ts` | `textLines` | task ux-s6b-01 |
 * | `render-diff.ts` | `diffLines` | task ux-s6b-02 |
 * | `dag-model.ts` | `stepState`, `dagModel` | task ux-s6b-03 |
 * | `render-dag.ts` | `stepGlyph`, `dagLines` | task ux-s6b-04 |
 * | `render-citation.ts` | `citationLines` | task ux-s6b-05 |
 * | `keys.ts` | `viewerKey` | task ux-s6b-06 |
 * | `verbs.ts` | `viewerVerbs`, `KIND_VERBS`, `verbsTitle` (the `.` verb menu, 2026-12-24) | lane |
 * | `placement.ts` | `viewerPlacement` | task ux-s6b-07 |
 * | `targets.ts` | `artifactTarget`, `taskTarget`, `loadPlan`, `packagePlan`, `replyContent`, `errorText` | task ux-s6b-08 |
 * | `targets-run.ts` | `runTaskShape`, `runLoadPlan`, `runReplyContent`, `runTitle` (traces, a run's log, its results; 2026-12-24) | lane runs |
 * | `render-traces.ts`, `render-results.ts`, `render-runlog.ts` | `tracesLines`, `resultsLines`, `runLogText` | lane runs |
 * | `run-verbs.ts` | the verbs of a run, a job, traces, a log and results in the `.` menu | lane runs |
 * | `frame.ts` | `bodyLines`, `viewerRows`, `viewerFooterKeys`, `viewerPageScreen` | lane |
 * | `controller.ts` | `createViewerController` (Solid; the mount) | lane |
 * | `targets-team.ts` | `detailTarget`, `readTeamTarget`, `teamView`, `loopView`, `planRunView`, `teamKindVerbs` (2026-12-24) | next-shell parity, teams |
 * | `render-team.ts`, `render-loop.ts`, `render-plan-run.ts` | `teamLines`, `loopLines`, `planRunLines` | next-shell parity, teams |
 *
 * **Chords** are the composer's names (`chordOf` in `../composer/keys.ts`):
 * `escape`, `up`, `down`, `pageup`, `pagedown`, `home`, `end`, `f5`,
 * `ctrl+t`, `ctrl+g`, and a key that types one character is that character.
 */

import type { StateKey } from "../../../../r4-console-core/src/render/index";
import type { MenuState, MenuVerb } from "../menu/types";
import type { ServingState } from "../../lib/workflow-serving";
import type { LoopView, PlanRunView, TeamView } from "./targets-team";
import type { ResultsView } from "./render-results";
import type { TracesView } from "./render-traces";
import type { SideQuestion } from "./side-questions";
import type { AgentEventsView, AgentView, EventPage } from "./targets-agent";
import type { WorkflowChunk } from "../../bridge/rpc-types.gen";

// ── what is shown ───────────────────────────────────────────────────────────

/** The viewers of this lane. A `table` artifact is shown by the file viewer;
 * a `figure` is refused (a terminal cannot draw it). */
export type ViewerKind = "file" | "diff" | "dag" | "log" | "job" | "report" | "terminal" | "citation" | "team" | "loop" | "planrun" | "shell" | "agent" | "agentlog" | "btw" | RunViewerKind;
/** The viewers of a workflow run beside its graph (lane runs, 2026-12-24:
 * WJ-01 traces, WJ-02 the run's log, WJ-03 its results). */
export type RunViewerKind = "traces" | "runlog" | "results";

interface TargetBase {
  /** The session the thing belongs to. */
  sid: string;
  /** The head row's title (a path, `job 468124`, a run's workflow name). */
  title: string;
  /** The Artifact it was opened from, when it was. */
  artifactId?: string;
  /** The Task it was opened from, when it was. */
  taskId?: string;
}

/** What one viewer shows: the kind and the one key that names its content. */
export type ViewerTarget =
  /** A file of the workspace; `path` as the artifact names it (relative to
   * the workspace root, or absolute inside it). */
  | (TargetBase & { kind: "file"; path: string })
  /** What the session changed in one file (`get_session_changes`); with
   * `source: "git"` the working tree's change against HEAD (`git diff`,
   * audit D1, 2026-12-24). */
  | (TargetBase & {
      kind: "diff";
      path: string;
      /** The diff the write tool reported, as the edit row carries it
       * (2026-12-24, parity row G01): shown when the session's changes do
       * not hold the file. */
      reported?: string;
      source?: "git";
    })
  /** A workflow run's step graph (`workflow.detail`, then `workflow.package`). */
  | (TargetBase & { kind: "dag"; executionId: string })
  /** The tail of a session-local job's log (`get_job_log`). */
  | (TargetBase & { kind: "log"; jobId: string })
  /** A durable (UMRS) job: its attempts (`get_job`) and traces
   * (`traces.job`), followed while it runs (shell2 parity J2, 2026-12-04). */
  | (TargetBase & { kind: "job"; jobId: string })
  /** A team-up's report (`teamup.report`), or a plan run's result
   * (`team.plan_result`), as text (shell2 parity G2, G8, 2026-12-04). */
  | (TargetBase & { kind: "report"; source: "teamup" | "plan"; id: string })
  /** A team-up (`teamup.status` and its `team_event` lines), followed while
   * it runs: every role's state, or one `role` in full (its prompt, its
   * last answer); `part: "logs"` is its changelog (`teamup.logs`) as text
   * (2026-12-24, next-shell parity: audit TEAM-1, TEAM-7). */
  | (TargetBase & { kind: "team"; teamId: string; role?: string; part?: "logs" })
  /** A research loop: its totals (`loops.status`), its tracks and recent
   * iterations (`research_loop.status`) (2026-12-24, audit LOOP-1). */
  | (TargetBase & { kind: "loop"; loopId: string })
  /** A plan run: its progress and result (`team.plan_result`) and its
   * agents' results (its `team_event` lines); `agent` names the one the
   * viewer was opened for (2026-12-24, audit PRUN-2, PRUN-3). */
  | (TargetBase & { kind: "planrun"; runId: string; agent?: string })
  /** A tool block's output, drawn as a terminal would leave it. */
  | (TargetBase & { kind: "terminal"; blockId: string })
  /** The passage a citation names (`citation.open { sid }`). 2026-12-24
   * (knowledge rows Ci1, Ci3): `sourceId` and `projectId` are the handles
   * the server opens the passage by when the session no longer holds the
   * label; `preview` is the passage text the citation row itself carried. */
  | (TargetBase & { kind: "citation"; citeSid: string; sourceId?: string; projectId?: string; preview?: string; turnId?: string })
  /** A sub-agent's facts (`inspect_subagent`; 2026-12-25, audit AGENT-1). */
  | (TargetBase & { kind: "agent"; agentId: string })
  /** One page of its raw events (AGENT-2); `trail`: the pages before it. */
  | (TargetBase & { kind: "agentlog"; agentId: string; page: EventPage; trail: readonly EventPage[] })
  /** The side questions of the session (`/btw`); this console holds them. */
  | (TargetBase & { kind: "btw" })
  /** The interactive terminal: the console's one PTY shell (audit T1,
   * 2026-12-24). The one viewer that takes typed keys; its rows are live
   * (`terminal-controller.ts`), nothing is read for it. */
  | (TargetBase & { kind: "shell" })
  | RunViewerTarget;

/** What the run viewers of 2026-12-24 show (`targets-run.ts`). */
export type RunViewerTarget =
  /** The execution traces of a run (`traces.execution`), of one step of it
   * (`step`: the same read, that step's rows), or of a job (`traces.job`). */
  | (TargetBase & { kind: "traces"; scope: "execution" | "job"; id: string; step?: string })
  /** The log of a run, or of one step (`workflow.logs { execution_id, step?, tail }`). */
  | (TargetBase & { kind: "runlog"; executionId: string; step?: string })
  /** What a run produced (`workflow.results { execution_id, native: true }`). */
  | (TargetBase & { kind: "results"; executionId: string });

/** Why a thing has no viewer. */
export interface Refusal {
  refused: string;
}

// ── how its content is read ────────────────────────────────────────────────

export type RpcParams = Readonly<Record<string, string | number | boolean>>;

export type LoadPlan =
  | { kind: "rpc"; method: string; params: RpcParams; timeoutMs: number }
  /** Read from the local workspace (`file-source.ts`). */
  | { kind: "file"; path: string }
  /** The body of a block of the session view. */
  | { kind: "block"; blockId: string }
  /** The working tree's change of one path against HEAD (`git-source.ts`). */
  | { kind: "git"; path: string }
  /** Nothing to read: the content is live (the terminal). */
  | { kind: "live" };

/** Every viewer RPC waits this long. */
export const VIEW_TIMEOUT_MS = 15_000;
/** Lines of a job log asked for. */
export const LOG_TAIL_LINES = 500;

// ── what was read ───────────────────────────────────────────────────────────

/** One step of a run's graph. `state` is a key of the core's one state
 * glyph table (`stateGlyph`), so the drawing and the list share glyphs. */
export interface DagStepView {
  name: string;
  /** Names of steps of the same model only; empty for a root. */
  dependsOn: readonly string[];
  state: StateKey;
  /** The status word as the record has it; absent when the record has no
   * row for the step (it has not started). 2026-12-24. */
  status?: string;
  /** Run detail from the record (`../../lib/workflow-exec-detail.ts`,
   * shell2 parity D7): `12s · gpu 3.0s · job 4711`; absent: none. Since
   * 2026-12-24 the error is `error`, on rows of its own. */
  detail?: string;
  /** The step's error as the record has it (`error`, else `stderr_tail`). */
  error?: string;
  /** When the step started, epoch ms (the record's `started_at`): a step
   * that has not ended shows how long it has run. 2026-12-24. */
  startedAt?: number;
  /** Whole seconds from the step's start to its end by the record's own
   * clock (`started_at`, `finished_at`); absent when `detail` already
   * carries the scheduler's measured time, or the record has no times. */
  seconds?: number;
  /** The step's serve badge (ADR-123 slice 5e); absent when the run's
   * serving block does not name the step. */
  serve?: DagServe;
}

/** A serve badge or an endpoint row (`../../lib/workflow-serving.ts`): its
 * state, whose glyph the renderer draws (never the spinner), and the words
 * after the glyph. */
export interface DagServe {
  state: ServingState;
  text: string;
}

/** A run's serving block as the viewer shows it (ADR-123 slice 5e). */
export interface DagServing {
  /** `serving 1/2 ready`; "" when no endpoint of the run's own is counted. */
  summary: string;
  /** One row per endpoint. */
  rows: readonly DagServe[];
  /** The one line when UMRS cannot say (`serving: detail unavailable (…)`); "" otherwise. */
  note: string;
  /** The run ended, a row outlives it and the viewer no longer reads the
   * run again (`live` is false): the section is as of the run's end. */
  asOfRunEnd: boolean;
  /** A row still holds its own window, or waits for its release: an ended
   * run is read again while this holds. */
  live: boolean;
}

export interface DagModel {
  runId: string;
  /** The workflow's name; "" when neither reply names it. */
  workflow: string;
  /** The run's status word as the record has it ("" when absent). */
  status: string;
  /** Definition order when a definition was read, else the record's order. */
  steps: readonly DagStepView[];
  /** No step declared a dependency: the steps were chained in order. */
  linear: boolean;
  /** Where the edges came from. */
  topology: "definition" | "record";
  /** `name@1.2.0 · 3f2a9c1d0b7e`: the version and code digest the run
   * pinned (ADR-113 D-4); absent when the record names neither. */
  label?: string;
  /** The measured-cost line (`costText`); absent when there is nothing to say. */
  cost?: string;
  /** The run's serving block; absent when the record has none (an older
   * server) or an empty one. */
  serving?: DagServing;
  /** Who, when, how far (WJ-09, 2026-12-24); absent fields were not sent. */
  facts?: RunFacts;
  /** What the run needs of the user, or why it ended badly: the state row
   * under the head (WJ-04, WJ-09). Absent: nothing to say. */
  attention?: RunAttention;
  /** Why the drawing is a plain chain when no definition was read (WJ-21). */
  note?: string;
  /** Artifacts the record itself lists; absent when it lists none. */
  outputs?: number;
  /** Child runs of a chunked workflow, in the wire's order. The renderer
   * bounds this family to twelve rows and names the remainder. */
  chunks?: readonly WorkflowChunk[];
}

/** A run's identity and progress as its record has them (WJ-09). */
export interface RunFacts {
  /** Epoch milliseconds. */
  startedAt?: number;
  finishedAt?: number;
  /** Who started it (`user_id`). */
  user?: string;
  /** The project it runs under (`durable_job.project_id`, else `params.project_id`). */
  project?: string;
  /** The server's own progress, 0 to 100. */
  percent?: number;
  /** `steps_done` and `steps_total` of the record. */
  done?: number;
  total?: number;
  /** The first characters of the code digest the run pinned. */
  digest?: string;
  /** The durable job that carries the run. */
  jobId?: string;
}

export type RunAttention =
  /** A step waits at a manual gate (`waiting_approval`). */
  | { kind: "gate"; step: string }
  /** The run failed: the step that failed ("" when none says so) and the
   * first line of the error. */
  | { kind: "failed"; step: string; error: string }
  /** A stop was asked for and the run has not ended yet. */
  | { kind: "stopping" };

/** One attempt of a durable job (`get_job` → `job.attempts[]`). */
export interface JobAttemptView {
  no: string;
  status: string;
  backend: string;
  startedAt: string;
  endedAt: string;
  detail: string;
}

/** A durable job as the job viewer shows it. */
export interface JobView {
  jobId: string;
  status: string;
  type: string;
  attempts: readonly JobAttemptView[];
  /** One line per trace row (`traces.job`); null when the read failed. */
  traces: readonly string[] | null;
  /** The job's facts in reading order (WJ-08, 2026-12-24): project, venue,
   * priority, attempts n/max, restart policy, time left, next run, created,
   * updated. Only what a reply carries. */
  facts?: readonly JobFact[];
  /** The run the job belongs to, and its step, when the rows say. */
  executionId?: string;
  step?: string;
  /** Why it is in its state (`terminal_reason`, else `state_reason`). */
  reason?: string;
  /** How far the cancel got, as a sentence (`cancel_state`, ADR-139 D-5):
   * the status "cancelled" alone does not say the work has ended. */
  cancel?: string;
  /** A job the agent started in this session (the companion's job manager,
   * `stop_job`, `get_job_log`), not a durable one: it has no attempts and
   * no traces, and `/job cancel` does not reach it (2026-12-31). */
  session?: true;
  /** What a session job was started for (`task_description`). */
  description?: string;
}

export interface JobFact {
  label: string;
  value: string;
}

export interface CitationView {
  title: string;
  sourceId: string;
  /** "" when the reply names none. */
  artifactId: string;
  text: string;
  chunks: readonly number[];
  /** Why `text` is only the preview its row carried: the passage could not
   * be read (2026-12-25, audit Ci3). Absent: `text` is the passage. */
  unread?: string;
}

export type ViewerContent =
  /** File, log and terminal: raw text (cleaned by `frame.ts`, not here). */
  | { kind: "text"; text: string }
  | { kind: "diff"; path: string; diffText: string }
  | { kind: "dag"; model: DagModel }
  | { kind: "job"; job: JobView }
  | { kind: "citation"; citation: CitationView }
  | { kind: "team"; team: TeamView }
  | { kind: "loop"; loop: LoopView }
  | { kind: "planrun"; run: PlanRunView }
  /** Lane runs, 2026-12-24 (a run's log is `text`). */
  | { kind: "traces"; traces: TracesView }
  | { kind: "results"; results: ResultsView }
  /** 2026-12-25: a sub-agent, its events, the side questions. */
  | { kind: "agent"; agent: AgentView }
  | { kind: "agentlog"; log: AgentEventsView }
  | { kind: "btw"; asked: readonly SideQuestion[] };

export type ViewerLoad =
  | { phase: "loading" }
  /** 2026-12-25: `stale` is why the last read again failed: the content is
   * the one before it, kept on screen. `note` is what the reader must know
   * of where the content came from (a file read outside the session's
   * worktree because that is not known). Both are rows under the head. */
  | { phase: "ready"; content: ViewerContent; stale?: string; note?: string }
  | { phase: "error"; message: string };

/** The focus bar and the folds of a viewer with rows (`list-keys.ts`). */
export interface ViewerList {
  cursor: number;
  /** The rows the user opened (true) or folded (false), by their key. */
  open: Readonly<Record<string, boolean>>;
}

/** A row of such a viewer in its body: lines `at` up to `end`. */
export interface ViewerItem {
  key: string;
  at: number;
  end: number;
  open: boolean;
}

// ── the viewer's own state ──────────────────────────────────────────────────

export interface ViewerState {
  target: ViewerTarget;
  load: ViewerLoad;
  /** The first body line shown (0-based), as last set by a key. */
  scroll: number;
  /** Show the tail: the body's last lines, whatever `scroll` says. */
  follow: boolean;
  /** Enter widened the viewer to the whole page (2026-12-24); absent: it
   * sits in its column beside the Thread. */
  zoom?: boolean;
  /** The verb menu (`.`), while it is open: it has every key (2026-12-24). */
  menu?: MenuState;
  /** A scroll key was used: a live run's graph no longer keeps its running
   * step on screen by itself (2026-12-24). */
  moved?: boolean;
  /** The rows of a list viewer; absent: the first row, folds as they start. */
  list?: ViewerList;
  /** The viewer this one was opened from by a verb, as it was left (its
   * content and scroll; its own `back` under it): Esc goes back to it
   * before it closes the viewer (2026-12-24). */
  back?: ViewerState;
  /** What else it was opened from (2026-12-25, UX review finding 6): the
   * Tasks list or a page. Esc shows that again, as it was left. Absent: the
   * Thread, or an answer of the console; Esc closes the viewer. */
  origin?: "tasks" | "page";
}

export interface ViewerKeyContext {
  /** Body rows on screen; PgUp and PgDn move this many. At least 1. */
  page: number;
  /** Body lines in all (`bodyLines(...).length`). */
  lines: number;
  /** The first body line on screen, when the frame chose it (a live run's
   * graph keeps its running step in view): a scroll key moves from there.
   * Absent: from `state.scroll`. */
  top?: number;
  /** The terminal is wide enough for a column beside the Thread, so Enter
   * switches between that column and the whole page; absent: Enter is not
   * the viewer's (a page is all there is). */
  zoomable?: boolean;
  /** The verbs `.` offers (`verbs.ts`); absent or empty: `.` is not the
   * viewer's key. */
  verbs?: readonly MenuVerb[];
  /** The rows of a list viewer; absent or empty: the body only scrolls. */
  items?: readonly ViewerItem[];
  /** The menu's title (what the verbs act on); default the target's title. */
  verbsTitle?: string;
}

export interface ViewerKeyResult {
  /** null: the viewer closes. */
  state: ViewerState | null;
  /** False: the key is not the viewer's (the caller may hand it on). */
  used: boolean;
  /** `reload`: read the content again. `{ verb }`: run the verb of that id
   * (chosen in the menu). `back`: show the viewer this one was opened from
   * (`state.back`). */
  effect?: "reload" | "back" | { verb: string };
}

// ── where it sits (plan section 2.2, "Side region") ────────────────────────

/** `page`: the viewer takes the Thread's rows (under 120 columns).
 * `drawer`: a right column in place of Tasks (120 to 159 columns, or wider
 * when Tasks is not shown). `below`: Tasks on top, the viewer under it, in
 * the same right column (160 columns and wider while Tasks is shown). */
export type ViewerMode = "page" | "drawer" | "below";

export interface ViewerPlacement {
  mode: ViewerMode;
  /** Columns of the right column (the border included); the whole width for a page. */
  sideWidth: number;
  /** Columns left for the Thread; 0 for a page. */
  threadWidth: number;
  /** Rows the Tasks list keeps above the viewer; 0 but for `below`. */
  tasksRows: number;
  /** Rows of the viewer (its head row included). */
  viewerRows: number;
}

/** In `below`, Tasks keeps at least this many rows... */
export const TASKS_MIN_ROWS = 4;
/** ...and the viewer at least this many. */
export const VIEWER_MIN_ROWS = 6;

/** The soft-wrap mark of a continued row (plan section 2.2, "Text width"). */
export const WRAP_MARK = "↪";
