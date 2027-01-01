/**
 * The verbs of the team-up, loop and plan-run viewers (2026-12-24,
 * next-shell parity wave; audit TEAM-7, TEAM-8, TEAM-9, TEAM-10, PRUN-3).
 * What the classic overlays did with letters (`r` run, `p` pause, `l` logs,
 * `o` report, `T` tailor, Enter on a role: its own chat) is a verb of the
 * viewer's `.` menu here.
 *
 * A verb that asks the server says what the server answered
 * (`replyWords`): `teamup.run` on a team that is over answers
 * `started: false`, and "done" would be untrue.
 *
 * Pure: the verbs of what is on screen; `controller.ts` runs them.
 */

import { questionOf } from "../menu/confirm";
import { VERB_LABELS } from "../menu/vocab";
import { plainStatus } from "../../../../r4-console-core/src/tasks/index";
import { teamState } from "./targets-team";
import type { ViewerState } from "./types";
import type { ViewerVerb } from "./verbs";

type Rec = Readonly<Record<string, unknown>>;

function rec(value: unknown): Rec {
  return typeof value === "object" && value !== null ? (value as Rec) : {};
}

function word(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function names(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : [];
}

// ── what a reply says ───────────────────────────────────────────────────────

/** `teamup.run`: the iteration started, or why it did not. */
export function runSaid(reply: unknown): string {
  const row = rec(reply);
  if (row.started === true) return `iteration ${typeof row.expected_iteration === "number" ? row.expected_iteration : "?"} started`;
  return `no iteration started: the team-up is ${word(row.status) || "not running"}`;
}

/** `teamup.pause|resume|cancel`, `loops.pause|resume|stop`: the status the
 * server now gives, and its own words when it has some. */
export function statusSaid(what: string): (reply: unknown) => string {
  return (reply) => {
    const row = rec(reply);
    const status = word(row.status);
    const said = status === "" ? `${what}: the server gave no status` : `${what} is now ${plainStatus(status)}`;
    return word(row.message) === "" ? said : `${said} (${word(row.message)})`;
  };
}

/** `teamup.tailor`: which prompts the root role wrote for this project. */
export function tailorSaid(reply: unknown): string {
  const row = rec(reply);
  const degraded = word(row.degraded);
  if (degraded !== "") return `the roles keep their default prompts: ${degraded}`;
  const tailored = names(row.tailored);
  if (tailored.length === 0) return "no prompt was rewritten: the roles keep their default prompts";
  const kept = names(row.kept_default);
  return `prompts rewritten for ${tailored.join(", ")}${kept.length > 0 ? `; default kept for ${kept.join(", ")}` : ""}`;
}

/** `team.plan_cancel`: the run's status after it settled, or the refusal. */
export function cancelSaid(reply: unknown): string {
  const row = rec(reply);
  if (row.ok === false && word(row.error) !== "") return `the plan run was not stopped: ${word(row.error)}`;
  return `the plan run is now ${plainStatus(word(row.status)) || "stopping"}`;
}

/** `teamup.spawn_agent_session`: the session the role answers in. */
export function talkSaid(reply: unknown): string {
  const row = rec(reply);
  if (word(row.session_id) === "") return "no session was opened for that role";
  return `talking to ${word(row.role) || "the role"}: its own session (${word(row.title) || word(row.session_id)})`;
}

// ── the verbs ───────────────────────────────────────────────────────────────

function live(status: string): boolean {
  const state = teamState(status);
  return status !== "" && (state === "running" || state === "waiting" || state === "needsYou");
}

function rpcVerb(id: string, label: string, method: string, params: Rec, done: string, said: (reply: unknown) => string): ViewerVerb {
  const confirm = questionOf(method);
  return { id, label, run: { kind: "rpc", method, params, done, reload: true, said }, ...(confirm === undefined ? {} : { confirm }) };
}

function copy(id: string, label: string, text: string): ViewerVerb {
  return { id, label, run: { kind: "copy", text, done: `copied ${text.length > 40 ? label.replace(/^copy /u, "the ") : text}` } };
}

/** Pause while it runs, resume while it is paused, stop while it lives. */
function lifecycle(status: string, methods: { pause: string; resume: string; stop: string }, params: Rec, what: string): ViewerVerb[] {
  if (!live(status)) return [];
  const paused = status.toLowerCase() === "paused";
  const step = paused
    ? rpcVerb("resume", VERB_LABELS.resume, methods.resume, params, "resuming", statusSaid(what))
    : rpcVerb("pause", VERB_LABELS.pause, methods.pause, params, "pausing", statusSaid(what));
  return [step, rpcVerb("stop", VERB_LABELS.stop, methods.stop, params, "stopping", statusSaid(what))];
}

const TEAM_METHODS = { pause: "teamup.pause", resume: "teamup.resume", stop: "teamup.cancel" };
const LOOP_METHODS = { pause: "loops.pause", resume: "loops.resume", stop: "loops.stop" };

type TeamTarget = Extract<ViewerState["target"], { kind: "team" }>;

function roleVerbs(target: TeamTarget, role: string, prompt: string): ViewerVerb[] {
  const base = { sid: target.sid, taskId: target.taskId, teamId: target.teamId };
  const talk: ViewerVerb = {
    id: "talk",
    label: `talk to ${role}`,
    run: { kind: "rpc", method: "teamup.spawn_agent_session", params: { session_id: target.teamId, role }, done: `opening ${role}`, said: talkSaid, session: true },
  };
  const team: ViewerVerb = { id: "team", label: "the whole team", run: { kind: "open", target: { kind: "team", ...base, title: target.title } } };
  return [talk, ...(prompt.trim() === "" ? [] : [copy("prompt", "copy prompt", prompt)]), team];
}

function teamVerbs(state: ViewerState): ViewerVerb[] {
  const target = state.target;
  if (target.kind !== "team") return [];
  const id = copy("copy", "copy team id", target.teamId);
  if (target.part === "logs" || state.load.phase !== "ready" || state.load.content.kind !== "team") return [id];
  const team = state.load.content.team;
  const shown = team.roles.find((role) => role.role === target.role);
  if (shown !== undefined) return [...roleVerbs(target, shown.role, shown.prompt), id];
  const params = { session_id: target.teamId };
  const base = { sid: target.sid, taskId: target.taskId, teamId: target.teamId };
  const going = live(team.status);
  return [
    ...(going ? [rpcVerb("run", VERB_LABELS.run, "teamup.run", params, "asking for the next iteration", runSaid)] : []),
    ...lifecycle(team.status, TEAM_METHODS, params, "the team-up"),
    { id: "report", label: VERB_LABELS.report, run: { kind: "open", target: { kind: "report", source: "teamup", id: target.teamId, sid: target.sid, title: `${target.title} report` } } },
    { id: "logs", label: VERB_LABELS.logs, run: { kind: "open", target: { kind: "team", ...base, part: "logs", title: `${target.title} log` } } },
    ...(going ? [rpcVerb("tailor", VERB_LABELS.tailor, "teamup.tailor", params, "tailoring", tailorSaid)] : []),
    ...team.roles.map((role): ViewerVerb => ({ id: `role:${role.role}`, label: `open ${role.role}`, run: { kind: "open", target: { kind: "team", ...base, role: role.role, title: role.role } } })),
    id,
  ];
}

function loopVerbs(state: ViewerState): ViewerVerb[] {
  if (state.target.kind !== "loop") return [];
  const id = copy("copy", "copy loop id", state.target.loopId);
  if (state.load.phase !== "ready" || state.load.content.kind !== "loop") return [id];
  return [...lifecycle(state.load.content.loop.status, LOOP_METHODS, { loop_id: state.target.loopId }, "the loop"), id];
}

function planRunVerbs(state: ViewerState): ViewerVerb[] {
  if (state.target.kind !== "planrun") return [];
  const id = copy("copy", "copy run id", state.target.runId);
  if (state.load.phase !== "ready" || state.load.content.kind !== "planrun") return [id];
  const run = state.load.content.run;
  const stop = live(run.status) ? [rpcVerb("stop", VERB_LABELS.stop, "team.plan_cancel", { run_id: state.target.runId, reason: "console stop" }, "stopping the plan run", cancelSaid)] : [];
  return [...stop, ...(run.resultPath === "" ? [] : [copy("path", "copy result path", run.resultPath)]), id];
}

/** The rows `verbs.ts` adds to `KIND_VERBS`. */
export const TEAM_KIND_VERBS = { team: teamVerbs, loop: loopVerbs, planrun: planRunVerbs } as const;
