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
 * | `placement.ts` | `viewerPlacement` | task ux-s6b-07 |
 * | `targets.ts` | `artifactTarget`, `taskTarget`, `loadPlan`, `packagePlan`, `replyContent`, `errorText` | task ux-s6b-08 |
 * | `frame.ts` | `bodyLines`, `viewerRows`, `viewerFooterKeys`, `viewerPageScreen` | lane |
 * | `controller.ts` | `createViewerController` (Solid; the mount) | lane |
 *
 * **Chords** are the composer's names (`chordOf` in `../composer/keys.ts`):
 * `escape`, `up`, `down`, `pageup`, `pagedown`, `home`, `end`, `f5`,
 * `ctrl+t`, `ctrl+g`, and a key that types one character is that character.
 */

import type { StateKey } from "../../../../r4-console-core/src/render/index";
import type { ServingState } from "../../lib/workflow-serving";

// ── what is shown ───────────────────────────────────────────────────────────

/** The viewers of this lane. A `table` artifact is shown by the file viewer;
 * a `figure` is refused (a terminal cannot draw it). */
export type ViewerKind = "file" | "diff" | "dag" | "log" | "job" | "report" | "terminal" | "citation";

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
  /** What the session changed in one file (`get_session_changes`). */
  | (TargetBase & { kind: "diff"; path: string })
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
  /** A tool block's output, drawn as a terminal would leave it. */
  | (TargetBase & { kind: "terminal"; blockId: string })
  /** The passage a citation names (`citation.open { sid }`). */
  | (TargetBase & { kind: "citation"; citeSid: string });

/** Why a thing has no viewer. */
export interface Refusal {
  refused: string;
}

// ── how its content is read ────────────────────────────────────────────────

export type RpcParams = Readonly<Record<string, string | number>>;

export type LoadPlan =
  | { kind: "rpc"; method: string; params: RpcParams; timeoutMs: number }
  /** Read from the local workspace (`file-source.ts`). */
  | { kind: "file"; path: string }
  /** The body of a block of the session view. */
  | { kind: "block"; blockId: string };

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
  /** Run detail from the record (`../../lib/workflow-exec-detail.ts`,
   * shell2 parity D7): `12s · gpu 3.0s · job 4711 · <error>`; absent: none. */
  detail?: string;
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
  /** The measured-cost line (`costLine`); absent when there is nothing to say. */
  cost?: string;
  /** The run's serving block; absent when the record has none (an older
   * server) or an empty one. */
  serving?: DagServing;
}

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
}

export interface CitationView {
  title: string;
  sourceId: string;
  /** "" when the reply names none. */
  artifactId: string;
  text: string;
  chunks: readonly number[];
}

export type ViewerContent =
  /** File, log and terminal: raw text (cleaned by `frame.ts`, not here). */
  | { kind: "text"; text: string }
  | { kind: "diff"; path: string; diffText: string }
  | { kind: "dag"; model: DagModel }
  | { kind: "job"; job: JobView }
  | { kind: "citation"; citation: CitationView };

export type ViewerLoad =
  | { phase: "loading" }
  | { phase: "ready"; content: ViewerContent }
  | { phase: "error"; message: string };

// ── the viewer's own state ──────────────────────────────────────────────────

export interface ViewerState {
  target: ViewerTarget;
  load: ViewerLoad;
  /** The first body line shown (0-based), as last set by a key. */
  scroll: number;
  /** Show the tail: the body's last lines, whatever `scroll` says. */
  follow: boolean;
}

export interface ViewerKeyContext {
  /** Body rows on screen; PgUp and PgDn move this many. At least 1. */
  page: number;
  /** Body lines in all (`bodyLines(...).length`). */
  lines: number;
}

export interface ViewerKeyResult {
  /** null: the viewer closes. */
  state: ViewerState | null;
  /** False: the key is not the viewer's (the caller may hand it on). */
  used: boolean;
  /** `reload`: read the content again. */
  effect?: "reload";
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
/** Prose (a citation) is capped at this many columns. */
export const PROSE_MAX = 100;
