/**
 * `team_event` lines → the task sources (2026-12-24, audit rows TEAM-2,
 * TEAM-3, PRUN-2 of the next-shell parity wave).
 *
 * The bridge pushes one line per fact of a running team-up (which role
 * thinks, what it called, what it said, how the iteration ended) and of a
 * plan run (an agent started, answered or failed; a gate asks; the budget).
 * The next shell dropped them, so a Tasks row moved only on the 5 s poll
 * and never said which role works.
 *
 * `foldTeamEvent` puts one line into `TaskSources`, the same rows the poll
 * fills. The Tasks rows then come from the one projection (`project.ts`),
 * so a poll and an event never disagree about a row: there is one source of
 * the row, and it survives a poll (`live` is in no reply, and a list or
 * status merge keeps the keys the reply lacks).
 *
 * Pure. Nothing is invented: a field the line does not carry is left as it
 * was.
 */

import { plainStatus, tokensLabel } from "./project";
import type { PlanAgentSource, PlanRunLive, TaskSources, TeamLiveSource, TeamRoleLive, TeamRunSource, TeamSource } from "./sources";

type Rec = Readonly<Record<string, unknown>>;

/** A live line is one row's activity: it is cut here, on a word when it can. */
export const LIVE_LINE_MAX = 96;
/** At most this many agents of one plan run are kept (the newest). */
export const PLAN_AGENTS_MAX = 200;

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((one): one is string => typeof one === "string" && one !== "") : [];
}

/** `value` on one line, at most `cap` characters, ending in `…` when cut. */
export function liveLine(value: unknown, cap = LIVE_LINE_MAX): string {
  const flat = text(value).replace(/\s+/g, " ").trim();
  return flat.length <= cap ? flat : `${flat.slice(0, cap - 1).trimEnd()}…`;
}

function joined(parts: readonly string[], separator = " "): string {
  return parts.filter((part) => part !== "").join(separator);
}

/** A plan line carries a run id and no team-up session id (the classic
 * `isPlanEvent`, `lib/plan-live.ts`). */
export function isPlanEvent(event: Rec): boolean {
  return text(event.run_id) !== "" && text(event.session_id) === "";
}

// ── team-ups ────────────────────────────────────────────────────────────────

type TeamStep = (team: TeamSource, live: TeamLiveSource, event: Rec) => TeamSource;

function withRole(live: TeamLiveSource, role: string, patch: TeamRoleLive): TeamLiveSource {
  if (role === "") return live;
  return { ...live, roles: { ...live.roles, [role]: { ...live.roles?.[role], ...patch } } };
}

/** The role that thinks now, after `role` changed to `status`. */
function activeAfter(live: TeamLiveSource, role: string, status: string): string | undefined {
  if (status === "thinking") return role;
  return live.activeRole === role ? undefined : live.activeRole;
}

/** The status the poll's own row of the role shows, kept in step. */
function withAgentStatus(team: TeamSource, role: string, status: string): TeamSource {
  const row = team.agents?.[role];
  return row === undefined ? team : { ...team, agents: { ...team.agents, [role]: { ...row, status } } };
}

const agentStatus: TeamStep = (team, live, event) => {
  const role = text(event.role);
  const status = text(event.status);
  if (role === "" || status === "") return { ...team, fromEvents: live };
  const next = { ...withRole(live, role, { status }), activeRole: activeAfter(live, role, status) };
  return { ...withAgentStatus(team, role, status), fromEvents: next };
};

/** One work fact of a role: `file_read {"path": …}`, `failed: lint timed out`. */
function activityLine(event: Rec): string {
  const kind = text(event.activity_kind);
  if (kind === "thinking") return "thinking";
  const failed = kind === "tool_result" && text(event.status) === "error";
  return liveLine(joined([failed ? "failed:" : "", text(event.name), text(event.preview)]));
}

/** How a run ended, in the words of a row: failed, done with role errors,
 * done and continuing, or done under the status the team now has. */
function outcomeOf(event: Rec): Pick<TeamLiveSource, "outcome" | "failed"> {
  const n = count(event.iteration) ?? 0;
  const error = liveLine(event.error_text);
  if (error !== "") return { outcome: `iteration ${n} failed: ${error}`, failed: true };
  const errors = Array.isArray(event.errors) ? event.errors.length : 0;
  if (errors > 0) return { outcome: `iteration ${n} done, ${errors} ${errors === 1 ? "role" : "roles"} failed`, failed: true };
  if (event.continued === true) return { outcome: `iteration ${n} done, continues`, failed: false };
  return { outcome: `iteration ${n} done (${plainStatus(text(event.status)) || "complete"})`, failed: false };
}

/** The roles' statuses are the run's: when it ends the poll's row says them. */
function withoutStatuses(roles: TeamLiveSource["roles"]): TeamLiveSource["roles"] {
  if (roles === undefined) return undefined;
  return Object.fromEntries(Object.entries(roles).map(([role, row]) => [role, { line: row.line }]));
}

const TEAM_STEPS: Readonly<Record<string, TeamStep>> = {
  team_started: (team, live, event) => {
    const roles = strings(event.roles);
    return { ...team, roles: roles.length > 0 ? roles : team.roles, crew_pack: text(event.crew) || team.crew_pack, fromEvents: live };
  },
  // A new iteration: what the roles said in the last one is over.
  iteration_started: (team) => ({ ...team, status: "running", fromEvents: {} }),
  agent_status: agentStatus,
  agent_message: (team, live, event) => ({ ...team, fromEvents: withRole(live, text(event.role), { line: liveLine(event.preview) }) }),
  agent_activity: (team, live, event) => ({ ...team, fromEvents: withRole(live, text(event.role), { line: activityLine(event) }) }),
  iteration_complete: (team, live) => ({ ...team, fromEvents: { ...live, activeRole: undefined } }),
  run_finished: (team, live, event) => ({
    ...team,
    status: text(event.status) || team.status,
    fromEvents: { ...live, ...outcomeOf(event), activeRole: undefined, roles: withoutStatuses(live.roles) },
  }),
};

/** The team's row with the facts every line carries: name and iteration. */
function teamBase(known: TeamSource | undefined, event: Rec): TeamSource {
  const id = text(event.session_id);
  const base: TeamSource = known ?? { session_id: id, name: "", status: "created", iteration: 0 };
  return {
    ...base,
    name: text(event.session_name) || base.name || id,
    iteration: count(event.iteration) ?? base.iteration,
    max_iterations: count(event.max_iterations) ?? base.max_iterations,
    updated_at: text(event.emitted_at) || base.updated_at,
  };
}

function foldTeam(sources: TaskSources, event: Rec): TaskSources {
  const id = text(event.session_id);
  const step = Object.hasOwn(TEAM_STEPS, text(event.kind)) ? TEAM_STEPS[text(event.kind)] : undefined;
  if (id === "" || step === undefined) return sources;
  const teams = sources.teams ?? [];
  const base = teamBase(teams.find((team) => team.session_id === id), event);
  const next = step(base, base.fromEvents ?? {}, event);
  const known = teams.some((team) => team.session_id === id);
  return { ...sources, teams: known ? teams.map((team) => (team.session_id === id ? next : team)) : [next, ...teams] };
}

// ── plan runs ───────────────────────────────────────────────────────────────

type PlanStep = (run: TeamRunSource, live: PlanRunLive, event: Rec) => TeamRunSource;

/** The agent's row after `patch`; a new row at the end, the oldest dropped
 * past `PLAN_AGENTS_MAX`. */
function withAgent(live: PlanRunLive, event: Rec, patch: Partial<PlanAgentSource>): PlanRunLive {
  const agent = text(event.agent) || "?";
  const rows = live.agents ?? [];
  const known = rows.find((row) => row.agent === agent);
  const next: PlanAgentSource = { agent, status: "running", ...known, ...patch };
  const agents = known ? rows.map((row) => (row.agent === agent ? next : row)) : [...rows, next].slice(-PLAN_AGENTS_MAX);
  return { ...live, agents };
}

function failedLine(event: Rec): string {
  const refused = strings(event.refused_tools);
  return liveLine(joined([text(event.reason) || "no answer", refused.length > 0 ? `refused ${refused.join(", ")}` : ""], " · "));
}

/** An agent ended: its state, its last words and its tokens. */
function agentEnd(status: string, said: (event: Rec) => string): PlanStep {
  return (run, live, event) => {
    const patch = { status, line: said(event), tokens: count(event.tokens) ?? null, ended_at: text(event.emitted_at) || undefined };
    return { ...run, fromEvents: withAgent(live, event, patch) };
  };
}

function gateAnswer(event: Rec): string {
  if (event.approved === true) return "approved";
  return event.answered === true ? "rejected" : "refused";
}

function roundLine(event: Rec): string {
  const tokens = (count(event.input_tokens) ?? 0) + (count(event.output_tokens) ?? 0);
  return joined([`round ${count(event.round) ?? "?"}`, tokens > 0 ? tokensLabel(tokens) : ""], " · ");
}

/** The cost after the run's own total (`spent_tokens`), when it gives one. */
function spentCost(run: TeamRunSource, event: Rec): TeamRunSource["cost"] {
  const spent = count(event.spent_tokens);
  return spent === undefined ? run.cost : { ...run.cost, tokens: spent };
}

const PLAN_STEPS: Readonly<Record<string, PlanStep>> = {
  plan_started: (run, live, event) => ({ ...run, status: "running", fromEvents: { ...live, started_at: text(event.emitted_at) || live.started_at } }),
  crew_plan_started: (run, live, event) => ({ ...run, name: run.name ?? (text(event.template) || text(event.crew) || null), status: text(event.status) || run.status, fromEvents: live }),
  phase: (run, live, event) => ({ ...run, phase: text(event.phase) || run.phase, fromEvents: live }),
  agent_started: (run, live, event) => ({
    ...run,
    fromEvents: withAgent(live, event, { status: "running", model: text(event.model) || null, started_at: text(event.emitted_at) || undefined, line: undefined }),
  }),
  agent_round: (run, live, event) => ({ ...run, fromEvents: withAgent(live, event, { line: roundLine(event) }) }),
  agent_tool: (run, live, event) => ({ ...run, fromEvents: withAgent(live, event, { line: liveLine(joined([text(event.tool) || "tool", text(event.state)])) }) }),
  agent_result: agentEnd("ok", (event) => liveLine(event.preview)),
  agent_failed: agentEnd("failed", failedLine),
  agent_cancelled: agentEnd("cancelled", () => ""),
  gate_requested: (run, live, event) => ({ ...run, fromEvents: { ...live, line: liveLine(`gate ${text(event.gate) || "?"} asks you: ${text(event.prompt)}`) } }),
  gate_answered: (run, live, event) => ({ ...run, fromEvents: { ...live, line: `gate ${text(event.gate) || "?"} ${gateAnswer(event)}` } }),
  budget_warning: (run, live) => ({ ...run, fromEvents: { ...live, line: "80% of the token budget spent" } }),
  budget_exhausted: (run, live, event) => ({ ...run, fromEvents: { ...live, line: liveLine(event.text) || "token budget exhausted" } }),
  plan_log: (run, live, event) => ({ ...run, fromEvents: { ...live, line: liveLine(event.text) || live.line } }),
  plan_finished: (run, live, event) => ({
    ...run,
    status: text(event.status) || run.status,
    error: text(event.error) || run.error,
    cost: spentCost(run, event),
    fromEvents: { ...live, line: undefined },
  }),
};

function runBase(known: TeamRunSource | undefined, event: Rec): TeamRunSource {
  const base: TeamRunSource = known ?? { run_id: text(event.run_id), kind: "plan", status: "running" };
  return { ...base, name: base.name ?? (text(event.plan) || null), updated_at: text(event.emitted_at) || base.updated_at };
}

function foldPlan(sources: TaskSources, event: Rec): TaskSources {
  const id = text(event.run_id);
  const step = Object.hasOwn(PLAN_STEPS, text(event.kind)) ? PLAN_STEPS[text(event.kind)] : undefined;
  if (step === undefined) return sources;
  const plans = sources.plans ?? [];
  const base = runBase(plans.find((run) => run.run_id === id), event);
  const next = step(base, base.fromEvents ?? {}, event);
  const known = plans.some((run) => run.run_id === id);
  return { ...sources, plans: known ? plans.map((run) => (run.run_id === id ? next : run)) : [next, ...plans] };
}

/**
 * `sources` with one `team_event` line folded in. The SAME object when the
 * line names no team-up and no plan run (a `team_start_error` has neither:
 * it is a Thread row, `src/project/team.ts`) or is of a kind nobody knows.
 * A line of a team or a run the sources do not have yet adds its row, so a
 * team that just started is a Task before the next poll lists it.
 */
export function foldTeamEvent(sources: TaskSources, event: unknown): TaskSources {
  if (typeof event !== "object" || event === null || Array.isArray(event)) return sources;
  const line = event as Rec;
  return isPlanEvent(line) ? foldPlan(sources, line) : foldTeam(sources, line);
}
