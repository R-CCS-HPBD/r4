/**
 * What a verb of a Task means as a command (plan section 3.3: commands use
 * the existing verbs, bridge RPC locally). Pure: a table from kind and verb
 * to the RPC the classic shell already uses; the mount runs the command.
 *
 * Checked 2026-11-26 against `r4/src/r4/companion/ui/bridge_server.py`
 * (`teamup.cancel|pause|resume { session_id }`, `loops.stop|pause|resume
 * { loop_id }`, `workflow.cancel { execution_id }`,
 * `session.venue_stop|venue_pause|venue_resume { session_id }`) and
 * `packages/r4-tui-v3/src/adapters/types.ts` (`cancelJob(id)`,
 * `retryJob(id)`: jobs have no bridge RPC of their own; since 2026-12-04
 * `run-verb.ts` runs them as the companion's `/job cancel|retry <id>`).
 * 2026-12-04 (G2, G8): a team-up's `run` and `report`; a plan run's stop
 * (`team.plan_cancel`, `team_plan_bridge.py`).
 */

import { type VerbId, runGateStep, taskVerbIds } from "../../../../r4-console-core/src/tasks/index";
import type { Task } from "../../../../r4-console-core/src/view/index";
import { runOfTask } from "../viewers/targets-run";
import type { VerbCommand, VerbView } from "./types";

/** The fields of a Task a command needs (`parentId`, `title` and
 * `activity`, when the caller has them: a step's run, its name and whether
 * it waits at a gate, 2026-12-24). */
export type VerbTask = Pick<Task, "id" | "sessionId" | "kind" | "state" | "steerable" | "external"> & Partial<Pick<Task, "parentId" | "title" | "activity">>;

type LifecycleVerb = "stop" | "pause" | "resume";
type CommandBuilder = (task: VerbTask, verb: VerbId) => VerbCommand;
type LifecycleBuilder = (task: VerbTask, verb: LifecycleVerb) => VerbCommand | undefined;

const LIFECYCLE_WORDS: Readonly<Record<LifecycleVerb, string>> = {
  stop: "stopping",
  pause: "pausing",
  resume: "resuming",
};

const TEAMUP_METHODS: Readonly<Record<LifecycleVerb, string>> = {
  stop: "teamup.cancel",
  pause: "teamup.pause",
  resume: "teamup.resume",
};

const LOOP_METHODS: Readonly<Record<LifecycleVerb, string>> = {
  stop: "loops.stop",
  pause: "loops.pause",
  resume: "loops.resume",
};

const VENUE_METHODS: Readonly<Record<LifecycleVerb, string>> = {
  stop: "session.venue_stop",
  pause: "session.venue_pause",
  resume: "session.venue_resume",
};

function refused(reason: string): VerbCommand {
  return { kind: "refused", reason };
}

function rpcCommand(method: string, params: Readonly<Record<string, string>>, done: string): VerbCommand {
  return { kind: "rpc", method, params, done };
}

function jobId(task: VerbTask): string | undefined {
  return task.external?.jobId ?? (task.kind === "job" ? idTail(task.id) : undefined);
}

function jobCommand(task: VerbTask, action: "cancelJob" | "retryJob"): VerbCommand {
  const id = jobId(task);
  if (id === undefined) return refused(`${action === "cancelJob" ? "stop" : "retry"} is not wired for a ${task.kind} yet`);
  const word = action === "cancelJob" ? "stopping" : "retrying";
  return { kind: "adapter", action, id, done: `${word} job ${id}` };
}

function teamupLifecycle(task: VerbTask, verb: LifecycleVerb): VerbCommand | undefined {
  const runId = task.external?.runId;
  if (runId !== undefined) return planLifecycle(runId, verb);
  return rpcCommand(TEAMUP_METHODS[verb], { session_id: idTail(task.id) }, `${LIFECYCLE_WORDS[verb]} the team-up`);
}

/** A TeamService plan run (`team.runs`): stop is the human's own cancel
 * (`team.plan_cancel`, no approval card, as the classic Work pane's `c`). */
function planLifecycle(runId: string, verb: LifecycleVerb): VerbCommand | undefined {
  if (verb !== "stop") return undefined;
  return rpcCommand("team.plan_cancel", { run_id: runId, reason: "console stop" }, "stopping the plan run");
}

/** `run`: the team-up's next iteration (`teamup.run`, the classic Team
 * detail's `r`). A plan run has no iteration to step. */
function teamupRun(task: VerbTask): VerbCommand {
  if (task.kind !== "teamup" || task.external?.runId !== undefined) return refused(`run is not wired for a ${task.kind} yet`);
  return rpcCommand("teamup.run", { session_id: idTail(task.id) }, "running the next iteration");
}

/** `tailor`: the root role rewrites every role's prompt for this project
 * (`teamup.tailor`, the classic Team detail's `T`; 2026-12-24, TEAM-9). */
function teamupTailor(task: VerbTask): VerbCommand {
  if (task.kind !== "teamup" || task.external?.runId !== undefined) return refused(`tailor is not wired for a ${task.kind} yet`);
  return rpcCommand("teamup.tailor", { session_id: idTail(task.id) }, "tailoring the role prompts to this project");
}

/** `talk`: one role's own session (`teamup.spawn_agent_session`, the
 * classic Enter on a role; 2026-12-24, TEAM-8). A role Task is
 * `role:<team id>:<role>`; the mount switches to the session the reply names. */
function roleTalk(task: VerbTask): VerbCommand {
  const rest = idTail(task.id);
  const cut = rest.lastIndexOf(":");
  if (task.kind !== "role" || cut <= 0 || cut === rest.length - 1) return refused(`talk is not wired for a ${task.kind} yet`);
  const role = rest.slice(cut + 1);
  return rpcCommand("teamup.spawn_agent_session", { session_id: rest.slice(0, cut), role }, `opening ${role}`);
}

function loopLifecycle(task: VerbTask, verb: LifecycleVerb): VerbCommand {
  return rpcCommand(LOOP_METHODS[verb], { loop_id: idTail(task.id) }, `${LIFECYCLE_WORDS[verb]} the loop`);
}

function workflowLifecycle(task: VerbTask, verb: LifecycleVerb): VerbCommand | undefined {
  if (verb !== "stop") return undefined;
  return rpcCommand("workflow.cancel", { execution_id: task.external?.runId ?? idTail(task.id) }, "stopping the run");
}

function venueLifecycle(task: VerbTask, verb: LifecycleVerb): VerbCommand | undefined {
  if (!task.steerable) return undefined;
  return rpcCommand(VENUE_METHODS[verb], { session_id: task.sessionId }, `${LIFECYCLE_WORDS[verb]} the task`);
}

const LIFECYCLE_BY_KIND: Readonly<Record<string, LifecycleBuilder>> = {
  teamup: teamupLifecycle,
  loop: loopLifecycle,
  workflow: workflowLifecycle,
  agent: venueLifecycle,
  role: venueLifecycle,
};

function lifecycleCommand(task: VerbTask, verb: LifecycleVerb): VerbCommand {
  const route = Object.hasOwn(LIFECYCLE_BY_KIND, task.kind) ? LIFECYCLE_BY_KIND[task.kind] : undefined;
  const command = route?.(task, verb);
  if (command) return command;
  if (verb === "stop" && jobId(task) !== undefined) return jobCommand(task, "cancelJob");
  return refused(`${verb} is not wired for a ${task.kind} yet`);
}

/** `approve gate` / `reject gate` on a step that waits at a manual gate
 * (2026-12-24, audit WJ-04): `workflow.approve_gate { execution_id,
 * step_name, approved }`. The step is named by its Task id
 * (`step:<run>:<name>`) under its run (`workflow:<run>`). */
function gateCommand(task: VerbTask, approved: boolean): VerbCommand {
  const run = runOfTask({ id: task.id, kind: task.kind, title: task.title ?? "", parentId: task.parentId, external: task.external });
  // The run's own row names the step it waits at (2026-12-25).
  const step = run?.step ?? runGateStep(task);
  if (run === undefined || step === undefined) return refused(`${approved ? "approve" : "reject"} needs a step that waits at a gate`);
  const done = approved ? `approved ${step}: the run goes on` : `rejected ${step}`;
  return { kind: "rpc", method: "workflow.approve_gate", params: { execution_id: run.runId, step_name: step }, flags: { approved }, done };
}

function viewCommand(task: VerbTask, view: VerbView): VerbCommand {
  return { kind: "view", view, taskId: task.id };
}

function copyCommand(task: VerbTask): VerbCommand {
  const text = task.external?.jobId ?? task.external?.runId ?? idTail(task.id);
  return { kind: "copy", text, done: `copied ${text}` };
}

const COMMANDS: Readonly<Record<VerbId, CommandBuilder>> = {
  stop: (task, verb) => lifecycleCommand(task, verb as LifecycleVerb),
  pause: (task, verb) => lifecycleCommand(task, verb as LifecycleVerb),
  resume: (task, verb) => lifecycleCommand(task, verb as LifecycleVerb),
  run: (task) => teamupRun(task),
  retry: (task) => jobCommand(task, "retryJob"),
  report: (task) => viewCommand(task, "report"),
  logs: (task) => viewCommand(task, "logs"),
  traces: (task) => viewCommand(task, "traces"),
  dag: (task) => viewCommand(task, "dag"),
  diff: () => refused("diff is not available for this task"),
  copy_id: (task) => copyCommand(task),
  tailor: (task) => teamupTailor(task),
  talk: (task) => roleTalk(task),
  results: (task) => viewCommand(task, "results"),
  approve: (task) => gateCommand(task, true),
  reject: (task) => gateCommand(task, false),
  details: (task) => viewCommand(task, "details"),
  events: (task) => viewCommand(task, "events"),
};

/** The part of a Task id after its first colon (`teamup:abc` → `abc`,
 * `step:run-1:train` → `run-1:train`); the whole id when it has no colon. */
export function idTail(id: string): string {
  const colon = id.indexOf(":");
  return colon < 0 ? id : id.slice(colon + 1);
}

/**
 * The command of verb `verb` on `task`.
 *
 * **Refused first.** A verb that is not in the core's `taskVerbIds(task)`
 * (the menu never offered it), and any string that is not a verb id:
 * `{ kind: "refused", reason: "<verb> is not available for this task" }`.
 *
 * | Verb | Command |
 * |---|---|
 * | `stop`, `pause`, `resume` on a `teamup` | `rpc` `teamup.cancel` (for stop), `teamup.pause`, `teamup.resume` with `{ session_id: idTail(task.id) }`; `done`: `stopping the team-up`, `pausing the team-up`, `resuming the team-up` |
 * | `stop` on a `teamup` plan run (`external.runId`, from `team.runs`) | `rpc` `team.plan_cancel` with `{ run_id, reason: "console stop" }`; `done`: `stopping the plan run` |
 * | `run` on a `teamup` | `rpc` `teamup.run` with `{ session_id: idTail(task.id) }`; `done`: `running the next iteration` |
 * | `report` on a `teamup` | `{ kind: "view", view: "report", taskId: task.id }` (`teamup.report` in a text viewer) |
 * | `tailor` on a `teamup` | `rpc` `teamup.tailor` with `{ session_id: idTail(task.id) }`; `done`: `tailoring the role prompts to this project` |
 * | `talk` on a `role` (`role:<team id>:<role>`) | `rpc` `teamup.spawn_agent_session` with `{ session_id, role }`; `done`: `opening <role>` |
 * | the same on a `loop` | `rpc` `loops.stop`, `loops.pause`, `loops.resume` with `{ loop_id: idTail(task.id) }`; `done`: `stopping the loop`, `pausing the loop`, `resuming the loop` |
 * | `stop` on a `workflow` | `rpc` `workflow.cancel` with `{ execution_id: task.external.runId ?? idTail(task.id) }`; `done`: `stopping the run` |
 * | `stop`, `pause`, `resume` on an `agent` or a `role` that is `steerable` | `rpc` `session.venue_stop`, `session.venue_pause`, `session.venue_resume` with `{ session_id: task.sessionId }`; `done`: `stopping the task`, `pausing the task`, `resuming the task` |
 * | `stop` on a `job`, or on any kind without a row above that carries `external.jobId` | `adapter` `cancelJob` with `id` = `external.jobId`, or `idTail(task.id)` for a job without one; `done`: `stopping job <id>` (`run-verb.ts` sends `/job cancel <id>`) |
 * | `retry` on a `job` | `adapter` `retryJob`, the same id; `done`: `retrying job <id>` |
 * | `logs`, `traces`, `dag`, `results`, and `details`, `events` of a sub-agent | `{ kind: "view", view: <the verb>, taskId: task.id }` |
 * | `approve`, `reject` on a step that waits at a gate | `rpc` `workflow.approve_gate` with `params: { execution_id, step_name }` and `flags: { approved: true | false }`; `done`: `approved <step>: the run goes on`, `rejected <step>` (2026-12-24) |
 * | `copy_id` | `copy` with `text` = `external.jobId ?? external.runId ?? idTail(task.id)`; `done`: `copied <text>` |
 * | `diff` | never offered by `taskVerbIds`, so the rule above refuses it: `diff is not available for this task` |
 * | an offered lifecycle verb with no row above | refused: `<verb> is not wired for a <kind> yet` |
 */
export function verbCommand(task: VerbTask, verb: string): VerbCommand {
  if (!Object.hasOwn(COMMANDS, verb) || !taskVerbIds(task).includes(verb as VerbId)) {
    return refused(`${verb} is not available for this task`);
  }
  return COMMANDS[verb as VerbId](task, verb as VerbId);
}
