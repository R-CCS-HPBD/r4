/** Lane UX-S4, task s4-07: what a verb of a Task means as a command. */

import { describe, expect, test } from "bun:test";

import { GATE_ACTIVITY, VERB_IDS, taskVerbIds } from "../../../r4-console-core/src/tasks/index";
import type { Task } from "../../../r4-console-core/src/view/index";
import { idTail, verbCommand } from "../../src/shell2/menu/actions";

function task(fields: Partial<Task> & Pick<Task, "id" | "kind">): Task {
  return { sessionId: "s1", title: "t", state: "running", steerable: false, ...fields };
}

const TEAM = task({ id: "teamup:tu-1", kind: "teamup" });
const LOOP = task({ id: "loop:lp-9", kind: "loop" });
const RUN = task({ id: "workflow:ex-3", kind: "workflow", external: { runId: "ex-3" } });
const JOB = task({ id: "job:468124", kind: "job", external: { jobId: "468124" } });

describe("idTail", () => {
  test("what follows the first colon", () => {
    expect(idTail("teamup:abc")).toBe("abc");
    expect(idTail("step:run-1:train")).toBe("run-1:train");
    expect(idTail("plain")).toBe("plain");
    expect(idTail("job:")).toBe("");
    expect(idTail("")).toBe("");
  });
});

describe("verbCommand: a team-up and a loop", () => {
  test("stop, pause and resume of a team-up are its RPCs", () => {
    expect(verbCommand(TEAM, "stop")).toEqual({ kind: "rpc", method: "teamup.cancel", params: { session_id: "tu-1" }, done: "stopping the team-up" });
    expect(verbCommand(TEAM, "pause")).toEqual({ kind: "rpc", method: "teamup.pause", params: { session_id: "tu-1" }, done: "pausing the team-up" });
    const asleep = { ...TEAM, state: "sleeping" as const };
    expect(verbCommand(asleep, "resume")).toEqual({ kind: "rpc", method: "teamup.resume", params: { session_id: "tu-1" }, done: "resuming the team-up" });
  });

  test("a team-up steps its next iteration and opens its report (G2, 2026-12-04)", () => {
    expect(verbCommand(TEAM, "run")).toEqual({ kind: "rpc", method: "teamup.run", params: { session_id: "tu-1" }, done: "running the next iteration" });
    expect(verbCommand({ ...TEAM, state: "done" }, "report")).toEqual({ kind: "view", view: "report", taskId: "teamup:tu-1" });
    expect(verbCommand({ ...TEAM, state: "done" }, "run")).toEqual({ kind: "refused", reason: "run is not available for this task" });
    expect(verbCommand(LOOP, "run")).toEqual({ kind: "refused", reason: "run is not available for this task" });
  });

  test("a plan run (team.runs, G8) stops through team.plan_cancel; it is not paused, stepped or reported", () => {
    const plan = task({ id: "teamrun:plan-7", kind: "teamup", external: { runId: "plan-7" } });
    expect(verbCommand(plan, "stop")).toEqual({ kind: "rpc", method: "team.plan_cancel", params: { run_id: "plan-7", reason: "console stop" }, done: "stopping the plan run" });
    expect(verbCommand(plan, "logs")).toEqual({ kind: "view", view: "logs", taskId: "teamrun:plan-7" });
    for (const verb of ["pause", "run", "report"]) expect(verbCommand(plan, verb).kind).toBe("refused");
  });

  test("stop, pause and resume of a loop are its RPCs", () => {
    expect(verbCommand(LOOP, "stop")).toEqual({ kind: "rpc", method: "loops.stop", params: { loop_id: "lp-9" }, done: "stopping the loop" });
    expect(verbCommand(LOOP, "pause")).toEqual({ kind: "rpc", method: "loops.pause", params: { loop_id: "lp-9" }, done: "pausing the loop" });
    const asleep = { ...LOOP, state: "sleeping" as const };
    expect(verbCommand(asleep, "resume")).toEqual({ kind: "rpc", method: "loops.resume", params: { loop_id: "lp-9" }, done: "resuming the loop" });
  });

  test("a verb the state does not offer is refused", () => {
    expect(verbCommand(TEAM, "resume")).toEqual({ kind: "refused", reason: "resume is not available for this task" });
    expect(verbCommand({ ...TEAM, state: "done" }, "stop")).toEqual({ kind: "refused", reason: "stop is not available for this task" });
    expect(verbCommand(LOOP, "retry")).toEqual({ kind: "refused", reason: "retry is not available for this task" });
  });
});

describe("verbCommand: a workflow run", () => {
  test("stop cancels the execution by its run id", () => {
    expect(verbCommand(RUN, "stop")).toEqual({ kind: "rpc", method: "workflow.cancel", params: { execution_id: "ex-3" }, done: "stopping the run" });
  });

  test("the run id wins over the Task id; without one the id's tail is used", () => {
    const renamed = task({ id: "workflow:local-name", kind: "workflow", external: { runId: "server-id" } });
    expect(verbCommand(renamed, "stop")).toMatchObject({ params: { execution_id: "server-id" } });
    const bare = task({ id: "workflow:ex-8", kind: "workflow" });
    expect(verbCommand(bare, "stop")).toMatchObject({ params: { execution_id: "ex-8" } });
  });

  test("logs, traces and the DAG are views of the Task", () => {
    expect(verbCommand(RUN, "logs")).toEqual({ kind: "view", view: "logs", taskId: "workflow:ex-3" });
    expect(verbCommand(RUN, "traces")).toEqual({ kind: "view", view: "traces", taskId: "workflow:ex-3" });
    expect(verbCommand(RUN, "dag")).toEqual({ kind: "view", view: "dag", taskId: "workflow:ex-3" });
  });

  test("a run has no pause and no retry", () => {
    expect(verbCommand(RUN, "pause").kind).toBe("refused");
    expect(verbCommand({ ...RUN, state: "failed" }, "retry")).toEqual({ kind: "refused", reason: "retry is not available for this task" });
  });
});

describe("verbCommand: jobs", () => {
  test("stop and retry of a job go to the adapter", () => {
    expect(verbCommand(JOB, "stop")).toEqual({ kind: "adapter", action: "cancelJob", id: "468124", done: "stopping job 468124" });
    expect(verbCommand({ ...JOB, state: "failed" }, "retry")).toEqual({ kind: "adapter", action: "retryJob", id: "468124", done: "retrying job 468124" });
  });

  test("a job without an external id uses the tail of its Task id", () => {
    const bare = task({ id: "job:77", kind: "job" });
    expect(verbCommand(bare, "stop")).toEqual({ kind: "adapter", action: "cancelJob", id: "77", done: "stopping job 77" });
  });

  test("a role or a step stops through the job it carries", () => {
    const role = task({ id: "role:tu-1:experiment", kind: "role", external: { jobId: "500" } });
    expect(verbCommand(role, "stop")).toEqual({ kind: "adapter", action: "cancelJob", id: "500", done: "stopping job 500" });
    const step = task({ id: "step:ex-3:train", kind: "step", external: { jobId: "501" } });
    expect(verbCommand(step, "stop")).toEqual({ kind: "adapter", action: "cancelJob", id: "501", done: "stopping job 501" });
  });

  test("a role without a job has no stop", () => {
    const role = task({ id: "role:tu-1:writer", kind: "role" });
    expect(verbCommand(role, "stop")).toEqual({ kind: "refused", reason: "stop is not available for this task" });
  });
});

describe("verbCommand: a steering venue", () => {
  const agent = task({ id: "agent:a1", kind: "agent", steerable: true, sessionId: "sess-9" });

  test("stop and pause go to the venue of the session", () => {
    expect(verbCommand(agent, "stop")).toEqual({ kind: "rpc", method: "session.venue_stop", params: { session_id: "sess-9" }, done: "stopping the task" });
    expect(verbCommand(agent, "pause")).toEqual({ kind: "rpc", method: "session.venue_pause", params: { session_id: "sess-9" }, done: "pausing the task" });
  });

  test("resume while it sleeps", () => {
    expect(verbCommand({ ...agent, state: "sleeping" }, "resume")).toEqual({
      kind: "rpc",
      method: "session.venue_resume",
      params: { session_id: "sess-9" },
      done: "resuming the task",
    });
  });

  test("steering wins over the job a role carries", () => {
    const role = task({ id: "role:tu-1:experiment", kind: "role", steerable: true, external: { jobId: "500" } });
    expect(verbCommand(role, "stop")).toMatchObject({ kind: "rpc", method: "session.venue_stop" });
  });

  test("a steerable step still stops through its job: steering is for agents and roles", () => {
    const step = task({ id: "step:ex-3:train", kind: "step", steerable: true, external: { jobId: "501" } });
    expect(verbCommand(step, "stop")).toEqual({ kind: "adapter", action: "cancelJob", id: "501", done: "stopping job 501" });
  });
});

describe("verbCommand: copy and the rest", () => {
  test("copy takes the job id, else the run id, else the tail of the Task id", () => {
    expect(verbCommand(JOB, "copy_id")).toEqual({ kind: "copy", text: "468124", done: "copied 468124" });
    expect(verbCommand(RUN, "copy_id")).toEqual({ kind: "copy", text: "ex-3", done: "copied ex-3" });
    expect(verbCommand(TEAM, "copy_id")).toEqual({ kind: "copy", text: "tu-1", done: "copied tu-1" });
    const both = task({ id: "step:ex-3:train", kind: "step", external: { jobId: "501", runId: "ex-3" } });
    expect(verbCommand(both, "copy_id")).toMatchObject({ text: "501" });
  });

  test("a kind nobody knows can only be copied", () => {
    const odd = task({ id: "hologram:h1", kind: "hologram" });
    expect(verbCommand(odd, "copy_id")).toEqual({ kind: "copy", text: "h1", done: "copied h1" });
    expect(verbCommand(odd, "stop")).toEqual({ kind: "refused", reason: "stop is not available for this task" });
    expect(verbCommand(odd, "logs").kind).toBe("refused");
  });

  test("diff is never offered, so it is refused", () => {
    expect(verbCommand(RUN, "diff")).toEqual({ kind: "refused", reason: "diff is not available for this task" });
  });

  test("a word that is no verb is refused, also a property of every object", () => {
    expect(verbCommand(RUN, "explode")).toEqual({ kind: "refused", reason: "explode is not available for this task" });
    expect(verbCommand(RUN, "toString").kind).toBe("refused");
    expect(verbCommand(RUN, "").kind).toBe("refused");
  });

  test("every verb the core offers for a Task has a command that is not refused", () => {
    const kinds = ["agent", "role", "teamup", "loop", "iteration", "workflow", "step", "job"];
    const states = ["queued", "running", "waiting", "sleeping", "done", "failed", "stopped"] as const;
    for (const kind of kinds) {
      for (const state of states) {
        for (const steerable of [false, true]) {
          for (const external of [undefined, { jobId: "9" }, { runId: "r" }]) {
            // A role Task is `role:<team id>:<role>` (the core's `taskIds.role`); a
            // step is named by its run and its name (`step:<run>:<name>`).
            const ids: Record<string, string> = { role: "role:t1:x", step: "step:r:x" };
            const one = task({ id: ids[kind] ?? `${kind}:x`, ...(kind === "step" ? { parentId: "workflow:r" } : {}), kind, state, steerable, external });
            for (const verb of taskVerbIds(one)) {
              const command = verbCommand(one, verb);
              expect(`${kind}/${state}/${verb}: ${command.kind}`).not.toBe(`${kind}/${state}/${verb}: refused`);
            }
          }
        }
      }
    }
  });

  test("a command never changes the Task", () => {
    const frozen = Object.freeze({ ...JOB, external: Object.freeze({ jobId: "468124" }) });
    for (const verb of VERB_IDS) verbCommand(frozen, verb);
    expect(frozen.external.jobId).toBe("468124");
  });
});

describe("verbCommand: a run's results and a step's gate (lane runs, 2026-12-24)", () => {
  test("WJ-03: results of a run is a view", () => {
    expect(verbCommand(RUN, "results")).toEqual({ kind: "view", view: "results", taskId: "workflow:ex-3" });
  });

  test("WJ-04: approve and reject name the run and the step, and carry a real boolean", () => {
    const step = task({ id: "step:ex-3:train", parentId: "workflow:ex-3", kind: "step", state: "waiting", title: "train", activity: GATE_ACTIVITY });
    expect(verbCommand(step, "approve")).toEqual({
      kind: "rpc",
      method: "workflow.approve_gate",
      params: { execution_id: "ex-3", step_name: "train" },
      flags: { approved: true },
      done: "approved train: the run goes on",
    });
    expect(verbCommand(step, "reject")).toEqual({
      kind: "rpc",
      method: "workflow.approve_gate",
      params: { execution_id: "ex-3", step_name: "train" },
      flags: { approved: false },
      done: "rejected train",
    });
    // A step name with a colon is kept whole; the run comes from `external` when the Task carries it.
    const odd = task({ id: "step:ex-3:a:b", parentId: "workflow:other", kind: "step", state: "waiting", external: { runId: "ex-3" }, activity: GATE_ACTIVITY });
    expect(verbCommand(odd, "approve")).toMatchObject({ params: { execution_id: "ex-3", step_name: "a:b" } });
    // 2026-12-25: the run's own row answers for the step it names, and for no other.
    const run = task({ id: "workflow:ex-3", kind: "workflow", state: "waiting", external: { runId: "ex-3" }, activity: `${GATE_ACTIVITY} at train: big` });
    expect(verbCommand(run, "approve")).toEqual({ kind: "rpc", method: "workflow.approve_gate", params: { execution_id: "ex-3", step_name: "train: big" }, flags: { approved: true }, done: "approved train: big: the run goes on" });
    expect(verbCommand({ ...run, activity: "train" }, "reject")).toEqual({ kind: "refused", reason: "reject is not available for this task" });
    // A step that names no run cannot be answered: said, not sent.
    expect(verbCommand(task({ id: "step:x", kind: "step", state: "waiting", title: "", activity: GATE_ACTIVITY }), "approve")).toEqual({ kind: "refused", reason: "approve needs a step that waits at a gate" });
    // A step that does not wait at a gate has no such verb.
    expect(verbCommand(task({ id: "step:ex-3:train", parentId: "workflow:ex-3", kind: "step", state: "running" }), "approve")).toEqual({ kind: "refused", reason: "approve is not available for this task" });
  });
});
