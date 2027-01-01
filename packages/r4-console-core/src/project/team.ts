/**
 * `team_event` lines in the Thread (2026-12-24, next-shell parity wave;
 * audit rows TEAM-2, TEAM-3, TEAM-4, PRUN-2).
 *
 * The bridge pushes one line per fact of a team-up or a plan run. Until now
 * the projection dropped the channel, so a team that failed to start said
 * nothing, and the end of a run was only a glyph that changed on the next
 * poll.
 *
 * `project()` does not call this module (`lines.ts` says why): a client
 * calls `projectTeamEvent` (index.ts) with the same wire entry.
 *
 * Two things happen with a line, in two places:
 *
 * - **Here**: what the user must not miss becomes a Thread note. A team
 *   that started, a start that failed (an error row), how each run ended
 *   with what the roles concluded, a plan run's agent results, its gate and
 *   its budget. One note per team or run, changed in place (`notes.ts`),
 *   so a team of ten iterations is one row, not ten. The line is also kept
 *   in a ring per team and per run: the detail viewers read it
 *   (`teamRing`, `planRing`).
 * - **`src/tasks/live.ts`** (`foldTeamEvent`): the same line moves the
 *   Tasks rows (which role works, what it did last, the run's agents).
 *
 * The Tasks rows are not emitted from here on purpose: the task poll owns
 * those rows and would overwrite an op of this module five seconds later.
 */

import { type Rec, isRecord } from "../view/fields";
import { isPlanEvent, liveLine } from "../tasks/live";
import { tokensLabel } from "../tasks/project";
import { upsertNote } from "./notes";
import { type Projection, count, emit, own, text } from "./state";

/** Lines kept per team-up and per plan run (the classic rings' caps). */
export const TEAM_RING_MAX = 200;
export const PLAN_RING_MAX = 300;
/** A role's conclusion in a note is cut here; the viewer has all of it. */
export const CONCLUSION_MAX = 240;

interface Rings {
  teams: Record<string, Rec[]>;
  plans: Record<string, Rec[]>;
}

/** The rings live beside the projection's own state, as the notes do: this
 * module's facts, not a field every projector has to know. */
type TeamProjection = Projection & { team?: Rings; notes?: Record<string, string> };

function ringsOf(p: Projection): Rings {
  const scoped = p as TeamProjection;
  // No prototype: session and run ids come off the wire.
  scoped.team ??= { teams: Object.create(null) as Rings["teams"], plans: Object.create(null) as Rings["plans"] };
  return scoped.team;
}

/** The `team_event` lines of team-up `sessionId`, oldest first. */
export function teamRing(p: Projection, sessionId: string): readonly Rec[] {
  return own(ringsOf(p).teams, sessionId) ?? [];
}

/** The `team_event` lines of plan run `runId`, oldest first. */
export function planRing(p: Projection, runId: string): readonly Rec[] {
  return own(ringsOf(p).plans, runId) ?? [];
}

function keep(table: Record<string, Rec[]>, id: string, line: Rec, cap: number): Rec[] {
  const ring = [...(own(table, id) ?? []), line].slice(-cap);
  table[id] = ring;
  return ring;
}

// ── notes ───────────────────────────────────────────────────────────────────

/** Where a started team or run is followed. Said only once a Task exists
 * for it (audit D4: the accepted-receipt promised Tasks before any did). */
const IN_TASKS = " · follow it in Tasks";

/** A note with detail under it (Enter on the row shows `body`). */
function note(p: Projection, at: number, key: string, summary: string, body = ""): void {
  upsertNote(p, at, key, summary);
  const blockId = own((p as TeamProjection).notes ?? {}, key);
  if (blockId !== undefined && body !== "") emit(p, at, "block.patch", { blockId, patch: { body } });
}

/** A failure nobody asked about in a turn: its own closed turn with one
 * error row, never folded. `hint` says what to do. */
function errorRow(p: Projection, at: number, key: string, summary: string, hint = ""): void {
  if (p.sid === null) return;
  const turnId = `note-${key}-${p.seq + 1}`;
  const block: Rec = { id: `${turnId}:e1`, turnId, kind: "error", state: "failed", summary, error: { kind: "tool" } };
  if (hint !== "") block.body = hint;
  emit(p, at, "turn.open", { turn: { id: turnId, user: "" } });
  emit(p, at, "block.add", { block });
  emit(p, at, "turn.close", { turnId, status: "done" });
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((one): one is string => typeof one === "string" && one !== "") : [];
}

function records(value: unknown): Rec[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function flat(value: unknown, cap: number): string {
  return liveLine(value, cap);
}

// ── team-ups ────────────────────────────────────────────────────────────────

function teamName(line: Rec): string {
  return text(line.session_name) || text(line.session_id);
}

type TeamNote = (p: Projection, at: number, line: Rec, ring: readonly Rec[]) => void;

export const TEAM_START_HINT = "nothing runs. fix what it names, arm the team again (/teamup on) and send the goal";

const teamStartError: TeamNote = (p, at, line) => {
  const goal = flat(line.goal, 80);
  const why = flat(line.error_text, 300) || "the server gave no reason";
  errorRow(p, at, "team-start", `the team did not start: ${why}`, goal === "" ? TEAM_START_HINT : `goal: ${goal}\n${TEAM_START_HINT}`);
};

const teamStarted: TeamNote = (p, at, line) => {
  const id = text(line.session_id);
  const crew = text(line.crew);
  const roles = strings(line.roles);
  const parts = [`team ${teamName(line)} started`, crew === "" ? "" : `crew ${crew}`, roles.length > 0 ? `roles ${roles.join(", ")}` : ""];
  note(p, at, `team:${id}`, `${parts.filter((part) => part !== "").join(" · ")}${IN_TASKS}`);
  const degraded = flat(isRecord(line.tailor) ? line.tailor.degraded : "", 160);
  if (degraded !== "") note(p, at, `team:${id}:tailor`, `the roles keep their default prompts: tailoring them to the project failed (${degraded})`);
};

/** Each role's last answer of the run, cut (`role: first words`). */
function conclusions(ring: readonly Rec[], iteration: number): string[] {
  const last = new Map<string, string>();
  for (const line of ring) {
    if (text(line.kind) !== "agent_message" || count(line.iteration) !== iteration) continue;
    const said = flat(line.preview, CONCLUSION_MAX);
    if (said !== "") last.set(text(line.role) || "?", said);
  }
  return [...last].map(([role, said]) => `${role}: ${said}`);
}

function roleErrors(line: Rec): string[] {
  return records(line.errors).map((row) => `${text(row.role) || "?"} failed: ${flat(row.error, 160)}`);
}

function runSummary(line: Rec, failed: number): string {
  const head = `team ${teamName(line)}: iteration ${count(line.iteration)} done`;
  if (failed > 0) return `${head}, ${failed} ${failed === 1 ? "role" : "roles"} failed`;
  return line.continued === true ? `${head}, continues` : `${head} (${text(line.status) || "complete"})`;
}

/** How a run ended. A run that threw is an error row; one that ended is
 * one note per team, with the roles' errors and conclusions under it. */
const runFinished: TeamNote = (p, at, line, ring) => {
  const id = text(line.session_id);
  const thrown = flat(line.error_text, 300);
  if (thrown !== "") {
    errorRow(p, at, `team:${id}:failed`, `team ${teamName(line)}: iteration ${count(line.iteration)} failed: ${thrown}`, "its roles and what they did are in Tasks");
    return;
  }
  const errors = roleErrors(line);
  const detail = [...errors, ...conclusions(ring, count(line.iteration))];
  note(p, at, `team:${id}:run`, runSummary(line, errors.length), detail.join("\n"));
};

const TEAM_NOTES: Readonly<Record<string, TeamNote>> = {
  team_start_error: teamStartError,
  team_started: teamStarted,
  run_finished: runFinished,
};

// ── plan runs ───────────────────────────────────────────────────────────────

const RESULT_KINDS: Readonly<Record<string, string>> = { agent_result: "ok", agent_failed: "failed", agent_cancelled: "cancelled" };

function planName(line: Rec, ring: readonly Rec[]): string {
  const named = ring.find((one) => text(one.plan) !== "");
  return text(line.plan) || text(named?.plan) || text(line.template) || text(line.crew) || text(line.run_id);
}

function resultLine(line: Rec): string {
  const how = RESULT_KINDS[text(line.kind)] ?? "?";
  const said = how === "ok" ? flat(line.preview, CONCLUSION_MAX) : flat(line.reason, 160);
  return `${text(line.agent) || "?"} ${how}${said === "" ? "" : `: ${said}`}`;
}

/** The newest result of each agent, in the order the agents first answered. */
function resultLines(ring: readonly Rec[]): Rec[] {
  const latest = new Map<string, Rec>();
  for (const line of ring) {
    if (Object.hasOwn(RESULT_KINDS, text(line.kind))) latest.set(text(line.agent) || "?", line);
  }
  return [...latest.values()];
}

function resultCounts(results: readonly Rec[]): string {
  const ok = results.filter((line) => text(line.kind) === "agent_result").length;
  const failed = results.length - ok;
  const tokens = results.reduce((sum, line) => sum + count(line.tokens), 0);
  const parts = [`${ok} ok`, failed > 0 ? `${failed} failed` : "", tokens > 0 ? tokensLabel(tokens) : ""];
  return parts.filter((part) => part !== "").join(" · ");
}

type PlanNote = (p: Projection, at: number, line: Rec, ring: readonly Rec[], name: string) => void;

const planResult: PlanNote = (p, at, line, ring, name) => {
  const results = resultLines(ring);
  note(p, at, `plan:${text(line.run_id)}`, `plan ${name}: ${resultCounts(results)}`, results.map(resultLine).join("\n"));
};

const planFinished: PlanNote = (p, at, line, ring, name) => {
  const id = text(line.run_id);
  const status = text(line.status) || "ended";
  const error = flat(line.error, 300);
  if (status === "failed" || error !== "") {
    errorRow(p, at, `plan:${id}:failed`, `plan ${name} ${status}: ${error || "the run gave no reason"}`, "its agents and their answers are in Tasks");
    return;
  }
  const results = resultLines(ring);
  const spent = count(line.spent_tokens);
  const parts = [`plan ${name} finished: ${status}`, results.length > 0 ? resultCounts(results) : "", spent > 0 && results.length === 0 ? tokensLabel(spent) : ""];
  note(p, at, `plan:${id}`, parts.filter((part) => part !== "").join(" · "), results.map(resultLine).join("\n"));
};

const PLAN_NOTES: Readonly<Record<string, PlanNote>> = {
  plan_started: (p, at, line, _ring, name) => note(p, at, `plan:${text(line.run_id)}`, `plan ${name} started${IN_TASKS}`),
  crew_plan_started: (p, at, line, _ring, name) => note(p, at, `plan:${text(line.run_id)}`, `plan ${name} started${IN_TASKS}`),
  agent_result: planResult,
  agent_failed: planResult,
  agent_cancelled: planResult,
  gate_requested: (p, at, line, _ring, name) =>
    note(p, at, `plan:${text(line.run_id)}:gate`, `plan ${name} waits for you: gate ${text(line.gate) || "?"}: ${flat(line.prompt, 160)}`),
  budget_warning: (p, at, line, _ring, name) => note(p, at, `plan:${text(line.run_id)}:budget`, `plan ${name}: 80% of its token budget is spent`),
  budget_exhausted: (p, at, line, _ring, name) =>
    errorRow(p, at, `plan:${text(line.run_id)}:budget`, `plan ${name}: ${flat(line.text, 200) || "the token budget is spent"}`, "the run stops starting agents; its results so far are in Tasks"),
  plan_finished: planFinished,
};

function planLine(p: Projection, at: number, line: Rec): void {
  const ring = keep(ringsOf(p).plans, text(line.run_id), line, PLAN_RING_MAX);
  own(PLAN_NOTES, text(line.kind))?.(p, at, line, ring, planName(line, ring));
}

function teamLine(p: Projection, at: number, line: Rec): void {
  const id = text(line.session_id);
  const ring = id === "" ? [] : keep(ringsOf(p).teams, id, line, TEAM_RING_MAX);
  own(TEAM_NOTES, text(line.kind))?.(p, at, line, ring);
}

/** One `{"team_event": {...}}` line. */
export function teamEvent(p: Projection, at: number, line: Rec): void {
  if (text(line.kind) === "") return;
  if (isPlanEvent(line)) planLine(p, at, line);
  else teamLine(p, at, line);
}
