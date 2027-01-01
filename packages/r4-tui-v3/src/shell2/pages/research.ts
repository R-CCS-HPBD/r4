/**
 * The Research page (2026-12-25; teams RES-1 to RES-4, keys C31, slash A29):
 * what the active project is after and whether it can run. `/research`
 * opens it. Only facts with a source are on it:
 *
 * | Group | Source |
 * |---|---|
 * | Goal, Hypotheses, Plan | the plan `/project plan` saved (`plan-file.ts`) |
 * | Ready to run? | the server's assessment (`knowledge.readiness`) |
 * | Last check on this computer | the report of `/project readiness`, from its job event |
 * | Research loops | the loops among this session's Tasks; they stay there |
 * | Project commands | the `/project` jobs this console saw |
 *
 * The classic pane also drew a status on every plan task (the constant
 * `pending`), a confidence of 50% where the plan had none, and an
 * autonomous-loop panel from demo data. The plan file keeps no status for a
 * task, so none is shown.
 *
 * Pure: replies in, rows out. The pages of a row are `research-details.ts`;
 * reading and acting are `research-page.ts`.
 */

import { type StateKey, plural } from "../../../../r4-console-core/src/render/index";
import type { Task } from "../../../../r4-console-core/src/view/index";
import type { ProjectJob } from "./jobs-watch";
import { type Rec, isRec, join, num, rec, rowsUnder, text } from "./read";
import type { PickerGroup, PickerItem } from "./types";

export const RESEARCH_GROUPS: readonly PickerGroup[] = [
  { key: "goal", title: "Goal" },
  { key: "ready", title: "Ready to run?" },
  { key: "check", title: "Last check on this computer" },
  { key: "hypotheses", title: "Hypotheses" },
  { key: "plan", title: "Plan" },
  { key: "loops", title: "Research loops" },
  { key: "jobs", title: "Project commands" },
];
export const RESEARCH_EMPTY = "no project in this session";
/** The `/project` jobs the page lists. */
export const JOBS_SHOWN = 4;

export type PlanRead = { kind: "none" } | { kind: "failed"; why: string } | { kind: "plan"; plan: Rec };

/** Everything the page is drawn from. */
export interface ResearchRead {
  project: string;
  plan: PlanRead;
  /** The reply of `knowledge.readiness`; undefined when it did not come. */
  readiness: unknown;
  /** Why it did not come; "" when it did. */
  readinessError: string;
  /** The last `/project readiness` report; null: none in this console. */
  check: Rec | null;
  jobs: readonly ProjectJob[];
  loops: readonly Task[];
}

// ── readiness ──────────────────────────────────────────────────────────────

/** The levels of UMRS `knowledge/readiness.py`, in words. */
const LEVELS: Readonly<Record<string, readonly [string, StateKey]>> = {
  ready: ["ready", "done"],
  partially_ready: ["can run, with gaps", "waiting"],
  not_ready: ["not ready", "failed"],
  blocked: ["blocked", "failed"],
};

export function levelOf(report: unknown): readonly [string, StateKey] {
  const level = text(rec(report).readiness_level).toLowerCase();
  return Object.hasOwn(LEVELS, level) ? (LEVELS[level] as readonly [string, StateKey]) : [level || "no level reported", "waiting"];
}

/** The person's approval, when the server says anything about it. */
export function approvalOf(report: unknown): string {
  const reply = rec(report);
  if (reply.approval_stale === true) return "approval lapsed";
  if (reply.user_approved === true) return join(["approved", text(reply.approved_by) === "" ? "" : `by ${text(reply.approved_by)}`]);
  return reply.user_approved === false ? "not approved" : "";
}

/** What to do about a blocker of the server, or "" for one it words itself.
 * It names the command that clears it: a verification report comes from
 * `verify_job` (the server's own hint names `verify`, which only answers). */
export function remedyOf(blocker: string, project: string): string {
  if (/no artifacts/iu.test(blocker)) return `add files with /upload, or /project import ${project} <paths>`;
  if (/verification/iu.test(blocker)) return `in a terminal, r4 project verify_job ${project}; /project findings ${project} lists what it found`;
  return "";
}

/** A blocker without the server's `; run r4 project …`, which names the
 * wrong command for a verification report: `remedyOf` says what to do. */
export function blockerText(blocker: string): string {
  return blocker.replace(/;\s*run r4 project .*$/iu, "");
}

/** `<what is wrong>. To fix: <what to do>`. */
export function withRemedy(problem: string, remedy: string): string {
  const said = problem.replace(/[.\s]+$/u, "");
  return remedy === "" ? said : `${said}. To fix: ${remedy}`;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map((one) => text(one)).filter((one) => one !== "") : [];
}

/** What stops the project: the server's blockers, else its failed checks
 * when it says the project cannot run. */
export function blockersOf(report: unknown): string[] {
  const reply = rec(report);
  const named = strings(reply.blockers);
  if (named.length > 0 || reply.can_run !== false) return named;
  return rowsUnder(reply, "readiness_checks")
    .filter((check) => check.passed !== true)
    .map((check) => join([text(check.check), text(check.details)]));
}

/** The readiness in one line: the Knowledge page's header row has it too. */
export function readinessRow(id: string, group: string, reply: unknown, error: string): PickerItem {
  const base = { id, group, title: "readiness", wrap: true };
  if (error !== "") return { ...base, detail: `not known: ${error}`, right: "", state: "failed" };
  const [words, state] = levelOf(reply);
  const first = blockersOf(reply)[0];
  return { ...base, detail: first === undefined ? words : `${words}: ${blockerText(first)}`, right: approvalOf(reply), state };
}

function readyRows(read: ResearchRead): PickerItem[] {
  const [words] = levelOf(read.readiness);
  const row = readinessRow("ready:server", "ready", read.readiness, read.readinessError);
  const blockers = read.readinessError === "" ? blockersOf(read.readiness) : [];
  // The blockers have rows of their own here, so the first row is the level.
  return [
    { ...row, ...(blockers.length === 0 ? {} : { detail: words }), lead: true },
    ...blockers.map((one, index): PickerItem => ({ id: `blocker:${index}`, group: "ready", title: "blocked by", detail: withRemedy(blockerText(one), remedyOf(one, read.project)), right: "", state: "failed", wrap: true, lead: true })),
  ];
}

const SEVERITY: Readonly<Record<string, StateKey>> = { critical: "failed", warning: "waiting" };

/** The issues of a local check worth a row (`info` ones are on its page). */
export function issuesOf(check: Rec | null): Rec[] {
  return rowsUnder(check, "issues").filter((issue) => Object.hasOwn(SEVERITY, text(issue.severity)));
}

function checkRows(check: Rec | null): PickerItem[] {
  if (check === null) return [];
  const [words, state] = levelOf(check);
  return [
    { id: "check:local", group: "check", title: "readiness", detail: join([words, text(check.recommendation)]), right: "", state, wrap: true, lead: true },
    ...issuesOf(check).map((issue, index): PickerItem => {
      const severity = text(issue.severity);
      return { id: `issue:${index}`, group: "check", title: severity, detail: withRemedy(text(issue.description), text(issue.recommendation)), right: "", state: SEVERITY[severity], wrap: true, lead: true };
    }),
  ];
}

// ── the plan ───────────────────────────────────────────────────────────────

/** The goal the plan was made for (`research_goal`, else its title). */
export function goalOf(plan: PlanRead): string {
  return plan.kind === "plan" ? text(plan.plan.research_goal) || text(plan.plan.title) : "";
}

export const NO_PLAN = "none yet: . then plan a goal";

function goalRow(plan: PlanRead): PickerItem {
  const base = { id: "goal:plan", group: "goal", title: "goal", right: "", wrap: true };
  if (plan.kind === "none") return { ...base, detail: NO_PLAN, enterable: false };
  if (plan.kind === "failed") return { ...base, detail: `not read: ${plan.why}`, state: "failed", enterable: false };
  const status = text(plan.plan.status);
  return { ...base, detail: goalOf(plan) || "the saved plan names no goal", right: status === "" ? "" : `plan: ${status}` };
}

/** `confidence 60%`; "" when the plan has no number. */
export function confidenceText(value: unknown): string {
  const n = num(value);
  return n === null ? "" : `confidence ${Math.round(n * 100)}%`;
}

/** `2 h`, `4 GPUs`: what the plan expects of an experiment. */
export function costOf(experiment: Rec): string {
  const hours = num(experiment.expected_runtime_hours) ?? 0;
  const resources = rec(experiment.required_resources);
  const gpus = num(resources.gpus) ?? num(resources.max_gpus) ?? 0;
  return join([hours > 0 ? `${hours} h` : "", gpus > 0 ? plural(gpus, "GPU", "GPUs") : ""]);
}

function planRows(plan: Rec): PickerItem[] {
  const hypotheses = rowsUnder(plan, "hypotheses").map((one, index): PickerItem => ({
    id: `hypothesis:${index}`, group: "hypotheses", title: `H${index + 1}`, detail: text(one.statement), right: confidenceText(one.confidence), wrap: true,
  }));
  const objectives = rowsUnder(plan, "objectives").map((one, index): PickerItem => ({
    id: `objective:${index}`, group: "plan", title: `objective ${index + 1}`, detail: text(one.description) || text(one.title), right: text(one.objective_type), wrap: true,
  }));
  const experiments = rowsUnder(plan, "experiments").map((one, index): PickerItem => ({
    id: `experiment:${index}`, group: "plan", title: `experiment ${index + 1}`, detail: text(one.title) || text(one.description), right: join([text(one.experiment_type), costOf(one)]), wrap: true,
  }));
  return [...hypotheses, ...objectives, ...experiments];
}

/** The plan entry a row stands for, or null. */
export function planEntryOf(plan: PlanRead, rowId: string): { kind: "hypothesis" | "objective" | "experiment"; entry: Rec } | null {
  const match = /^(hypothesis|objective|experiment):(\d+)$/u.exec(rowId);
  if (match === null || plan.kind !== "plan") return null;
  const kind = match[1] as "hypothesis" | "objective" | "experiment";
  const lists = { hypothesis: "hypotheses", objective: "objectives", experiment: "experiments" } as const;
  const entry = rowsUnder(plan.plan, lists[kind])[Number(match[2])];
  return entry === undefined ? null : { kind, entry };
}

// ── loops and jobs ─────────────────────────────────────────────────────────

function loopRow(loops: readonly Task[]): PickerItem {
  const counts = new Map<string, number>();
  for (const loop of loops) counts.set(loop.state, (counts.get(loop.state) ?? 0) + 1);
  const words = join([...counts].map(([state, n]) => `${n} ${state}`));
  const running = (counts.get("running") ?? 0) > 0;
  return { id: "loops:all", group: "loops", title: "in Tasks", detail: words || "none in this session yet", right: "/tasks", lead: true, ...(running ? { state: "running" as const } : {}) };
}

const JOB_WORDS: Readonly<Record<ProjectJob["phase"], readonly [string, StateKey]>> = {
  started: ["running", "running"],
  done: ["done", "done"],
  error: ["failed", "failed"],
  cancelled: ["cancelled", "stopped"],
};

function jobLoop(job: ProjectJob): string {
  return job.operation === "run" && job.phase === "done" && isRec(job.result) ? text(job.result.loop_id) : "";
}

function jobRow(job: ProjectJob): PickerItem {
  const [words, state] = JOB_WORDS[job.phase];
  const loop = jobLoop(job);
  return {
    id: `job:${job.id}`, group: "jobs", title: job.operation, state, right: words, wrap: true,
    detail: job.error || (loop === "" ? "" : `started the loop ${loop}`),
    enterable: loop !== "",
  };
}

/** The loop a job row opens; "" for a row that opens none. */
export function loopOfRow(read: ResearchRead, rowId: string): string {
  const job = read.jobs.find((one) => `job:${one.id}` === rowId);
  return job === undefined ? "" : jobLoop(job);
}

// ── the page ───────────────────────────────────────────────────────────────

/** The verbs of a row (`research-actions.ts` has what each does). */
function verbsOf(row: PickerItem, read: ResearchRead): string[] {
  const running = row.group === "jobs" && row.right === "running" ? ["cancel"] : [];
  const about = row.group === "loops" || row.group === "jobs" || row.detail === NO_PLAN ? [] : ["ask"];
  const start = goalOf(read.plan) === "" ? ["plan"] : ["run", "plan"];
  return [...running, ...about, ...start, "readiness", "import", "init", "projects"];
}

const NO_PROJECT: PickerItem = {
  id: "goal:none", group: "goal", title: "no project", detail: "this session has none: pick one, or /project create <id>", right: "", actions: ["projects"], enterable: false, wrap: true,
};

/** Every row of the page, in the order of `RESEARCH_GROUPS`. */
export function researchItems(read: ResearchRead): PickerItem[] {
  if (read.project === "") return [NO_PROJECT];
  const rows = [
    goalRow(read.plan),
    ...readyRows(read),
    ...checkRows(read.check),
    ...(read.plan.kind === "plan" ? planRows(read.plan.plan) : []),
    loopRow(read.loops),
    ...read.jobs.slice(0, JOBS_SHOWN).map(jobRow),
  ];
  return rows.map((row) => ({ ...row, actions: verbsOf(row, read) }));
}
