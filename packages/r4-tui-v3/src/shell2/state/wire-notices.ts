/**
 * What the console says about a one-way line of the wire that is not
 * conversation (next-shell parity, 2026-12-24, lane chrome): a watched job
 * or run that ended (audit G11, WJ-14), a project job (WJ-15), a search
 * server's start (slash A10), a worktree the agent or auto mode entered
 * (G13 / slash A11). The classic shell wrote each as a system notice in the
 * chat; here each is a toast that keeps its severity in the notice history
 * (`/log`), and the ones the user would look for later are also a note row
 * of the Thread (`note`: its key, so a repeat changes the row it has).
 *
 * Pure: a line in, at most one notice out. Only identifiers and end states
 * are read: never a result body, a log or a path's content (the classic
 * `lib/job-notification-text.ts` rule).
 */

import type { Projection } from "../../../../r4-console-core/src/project/index";
import { upsertNote } from "../../../../r4-console-core/src/project/notes";
import type { ViewOp } from "../../../../r4-console-core/src/view/index";

import { cancelSentence, cancelUnconfirmed } from "../../lib/cancel-state";
import { startedLoop } from "../pages/jobs-watch";

export type Severity = "info" | "success" | "warning" | "error";

/**
 * The ops of a note the console itself puts in the Thread: one closed note
 * turn per `key`; the same key again changes the row it has. `project()`
 * drops the lines these notes come from (the inventory's rows say so), so
 * the note is made here with the projection's own note builder: its ops
 * count on from the projection's, and the next wire line is not older
 * than them. No ops before a session and for an empty text.
 */
export function noteOps(projection: Projection, at: number, key: string, text: string): ViewOp[] {
  projection.out = [];
  upsertNote(projection, at, key, text);
  return projection.out;
}

export interface WireNotice {
  severity: Severity;
  text: string;
  /** The key of the Thread note this notice also is; absent: a toast only. */
  note?: string;
}

type Rec = Record<string, unknown>;

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function word(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

// ── a watched job or run that ended ─────────────────────────────────────────

/** The end states of `job_notification` (ADR-105 D-5): mark, words, severity. */
const JOB_ENDS: Readonly<Record<string, readonly [string, string, Severity]>> = {
  succeeded: ["✓", "succeeded", "success"],
  completed: ["✓", "succeeded", "success"],
  failed: ["✗", "failed", "error"],
  cancelled: ["■", "was stopped", "warning"],
  lost: ["✗", "failed: lost", "error"],
};
const ID_MAX = 128;

/** What follows the id. A cancel the scheduler has not confirmed (ADR-139
 * D-5) is not an end: the line says how far the cancel got, in place of
 * `was stopped`. */
function jobWords(end: readonly [string, string, Severity], state: unknown): string {
  return cancelUnconfirmed(state) ? `: ${cancelSentence(state)}` : ` ${end[1]}`;
}

/** `✓ job 468124 succeeded`, `✗ run fx-run-7 failed`, and for a cancel that
 * is not confirmed `■ job 468124: Cancel requested; …`. A line of another
 * session, a state that is not an end and a line with no id give none. */
function jobNotice(payload: Rec, sid: string): WireNotice | undefined {
  const owner = word(payload.session_id);
  if (owner !== "" && owner !== sid) return undefined;
  const status = word(payload.status);
  const end = Object.hasOwn(JOB_ENDS, status) ? JOB_ENDS[status] : undefined;
  const [noun, id] = word(payload.job_id) !== "" ? ["job", word(payload.job_id)] : ["run", word(payload.execution_id)];
  if (end === undefined || id === "") return undefined;
  const short = id.slice(0, ID_MAX);
  return { severity: end[2], text: `${end[0]} ${noun} ${short}${jobWords(end, payload.cancel_state)}`, note: `${noun}:${short}` };
}

// ── /project import | init | plan | run ─────────────────────────────────────

/** The phases that are said; `progress` is too frequent to be a row
 * (classic `commands/project-job-events.ts`). */
const PROJECT_PHASES: Readonly<Record<string, readonly [string, Severity]>> = {
  started: ["·", "info"],
  done: ["✓", "success"],
  error: ["✗", "error"],
};

function projectText(mark: string, operation: string, payload: Rec): string {
  const phase = word(payload.phase);
  const message = word(payload.message) || phase;
  // 2026-12-25 (teams RES-2): a started loop is named, with what opens it.
  const loop = startedLoop(payload);
  if (loop !== "") return `${mark} project run: loop ${loop.slice(0, ID_MAX)} started · /loop status ${loop.slice(0, ID_MAX)} opens it`;
  if (phase !== "error") return `${mark} project ${operation}: ${message}`;
  return `${mark} project ${operation} failed: ${word(payload.error) || message}`;
}

/** `✓ project import: 12 files indexed`, `✗ project plan failed: no findings`. */
function projectNotice(payload: Rec): WireNotice | undefined {
  const phase = word(payload.phase);
  const known = Object.hasOwn(PROJECT_PHASES, phase) ? PROJECT_PHASES[phase] : undefined;
  const operation = word(payload.operation);
  if (known === undefined || operation === "") return undefined;
  return { severity: known[1], text: projectText(known[0], operation, payload), note: `project:${word(payload.jobId) || operation}` };
}

// ── /search-server up ───────────────────────────────────────────────────────

/** A start's progress, then its end. The end names the next step. */
function searchNotice(event: Rec): WireNotice {
  if (event.phase === "progress") return { severity: "info", text: `search server: ${word(event.message) || "starting"}` };
  if (event.phase === "done") return { severity: "success", text: `✓ search server ready${word(event.url) === "" ? "" : ` at ${word(event.url)}`} · web_search works with public web access` };
  const why = word(event.reason) || word(event.state) || "unknown error";
  const hint = word(event.hint) === "" ? "" : `; ${word(event.hint)}`;
  return { severity: "error", text: `✗ search server not started: ${why}${hint}` };
}

// ── a worktree the user did not enter by hand ───────────────────────────────

const WORKTREE_SOURCES: Readonly<Record<string, string>> = { agent: "the agent", auto: "auto mode" };

/** `the agent entered worktree fx-fit · /worktree exit leaves it`. A
 * worktree the user entered with `/worktree` already has its own answer. */
function worktreeNotice(event: Rec): WireNotice | undefined {
  const who = Object.hasOwn(WORKTREE_SOURCES, word(event.source)) ? WORKTREE_SOURCES[word(event.source)] : undefined;
  if (event.ok !== true || who === undefined) return undefined;
  const id = isRec(event.worktree) ? word(event.worktree.id) : "";
  if (event.action === "enter") return { severity: "warning", text: `${who} entered worktree ${id || "(unnamed)"} · /worktree exit leaves it` };
  return { severity: "info", text: `${who} left the worktree` };
}

type Reader = (payload: Rec, sid: string) => WireNotice | undefined;

const READERS: Readonly<Record<string, Reader>> = {
  job_notification: jobNotice,
  project_job_event: projectNotice,
  search_server_event: searchNotice,
  worktree_event: worktreeNotice,
};

/** The notice of one line the bridge sent; undefined for every other line. */
export function wireNotice(line: unknown, sid: string): WireNotice | undefined {
  if (!isRec(line)) return undefined;
  for (const [key, read] of Object.entries(READERS)) {
    const payload = line[key];
    if (isRec(payload)) return read(payload, sid);
  }
  return undefined;
}
