/**
 * The verb table (plan section 2.6, "Verbs"): keyed by kind, state and
 * `steerable`, derived on the client, never carried in the contract.
 */

import { describe, expect, test } from "bun:test";

import { type VerbTask, VERB_IDS, taskVerbIds, taskVerbs, verbLine, verbPhase } from "../../src/tasks";
import { TASK_KINDS, type TaskState } from "../../src/view";

const STATES: TaskState[] = ["queued", "running", "waiting", "sleeping", "done", "failed", "stopped"];
const LIVE: TaskState[] = ["queued", "running", "waiting", "sleeping"];

function task(kind: string, state: TaskState, steerable = false, external?: VerbTask["external"]): VerbTask {
  return { kind, state, steerable, external };
}

function line(kind: string, state: TaskState, steerable = false, external?: VerbTask["external"]): string {
  return verbLine(taskVerbs(task(kind, state, steerable, external)));
}

/** Every (kind, state, steerable) of the contract. */
function everyTask(): VerbTask[] {
  return TASK_KINDS.flatMap((kind) => STATES.flatMap((state) => [task(kind, state), task(kind, state, true)]));
}

describe("taskVerbs", () => {
  test("the menus of the plan's mockups", () => {
    expect(line("step", "running", false, { jobId: "468124" })).toBe("stop · logs · traces · copy job id");
    expect(line("workflow", "running", false, { runId: "wf-1" })).toBe("stop · logs · traces · open DAG · copy run id");
    expect(line("job", "running", false, { jobId: "468124" })).toBe("stop · logs · copy job id");
    // `.` on the role `experiment`, which carries job 468124 (plan 2.3 [80-D]).
    expect(line("role", "running", false, { jobId: "468124" })).toBe("stop · logs · copy job id");
  });

  test("the table, kind by kind", () => {
    const row = (kind: string) => (["running", "sleeping", "done", "failed"] as const).map((state) => taskVerbIds(task(kind, state)).join(" "));
    expect(row("agent")).toEqual(["logs copy_id", "logs copy_id", "logs copy_id", "logs copy_id"]);
    expect(row("role")).toEqual(row("agent"));
    expect(row("teamup")).toEqual(["stop pause run report logs copy_id", "stop resume run report logs copy_id", "report logs copy_id", "report logs copy_id"]);
    expect(row("loop")).toEqual(["stop pause logs copy_id", "stop resume logs copy_id", "logs copy_id", "logs copy_id"]);
    expect(row("iteration")).toEqual(["logs copy_id", "logs copy_id", "logs copy_id", "logs copy_id"]);
    expect(row("workflow")).toEqual(["stop logs traces dag copy_id", "stop logs traces dag copy_id", "logs traces dag copy_id", "logs traces dag copy_id"]);
    expect(row("step")).toEqual(["logs traces copy_id", "logs traces copy_id", "logs traces copy_id", "logs traces copy_id"]);
    expect(row("job")).toEqual(["stop logs copy_id", "stop logs copy_id", "logs copy_id", "retry logs copy_id"]);
  });

  test("a team-up steps one iteration and reports at any phase (classic Team detail r and o; G2)", () => {
    expect(line("teamup", "running")).toBe("stop · pause · run iteration · report · logs · copy id");
    expect(line("teamup", "queued")).toBe("stop · pause · run iteration · report · logs · copy id");
    expect(line("teamup", "sleeping")).toBe("stop · resume · run iteration · report · logs · copy id");
    expect(line("teamup", "done")).toBe("report · logs · copy id");
  });

  test("a TeamService plan run (team.runs, G8) stops while live and is read in every phase; never paused or stepped", () => {
    const plan = { runId: "plan-1" };
    expect(line("teamup", "running", false, plan)).toBe("stop · logs · copy run id");
    expect(line("teamup", "sleeping", false, plan)).toBe("stop · logs · copy run id");
    expect(line("teamup", "done", false, plan)).toBe("logs · copy run id");
    expect(line("teamup", "failed", false, plan)).toBe("logs · copy run id");
  });

  test("a loop can be paused and a paused loop resumed (`loops.pause`, `loops.resume`)", () => {
    expect(line("loop", "running")).toBe("stop · pause · logs · copy id");
    expect(line("loop", "sleeping")).toBe("stop · resume · logs · copy id");
  });

  test("only a job can be retried: no RPC retries a workflow run", () => {
    const retried = everyTask().filter((row) => taskVerbIds(row).includes("retry"));
    expect(new Set(retried.map((row) => `${row.kind} ${row.state}`))).toEqual(new Set(["job failed", "job stopped"]));
  });

  test("no row offers a diff: the shell has none of one Task", () => {
    expect(everyTask().some((row) => taskVerbIds(row).includes("diff"))).toBe(false);
    expect(VERB_IDS).toContain("diff");
  });

  test("a step, an agent and a role stop only through the job they carry", () => {
    const job = { jobId: "468124" };
    for (const kind of ["step", "agent", "role"]) {
      expect(taskVerbIds(task(kind, "running"))).not.toContain("stop");
      expect(taskVerbIds(task(kind, "running", false, { runId: "r" }))).not.toContain("stop");
      expect(taskVerbIds(task(kind, "running", false, job))[0]).toBe("stop");
      expect(taskVerbIds(task(kind, "done", false, job))).not.toContain("stop");
    }
    expect(taskVerbIds(task("iteration", "running", false, job))).not.toContain("stop");
    expect(taskVerbIds(task("step", "running", true))).not.toContain("stop");
  });

  test("steerable adds stop and pause to a running agent or role, stop and resume to a sleeping one", () => {
    expect(taskVerbIds(task("agent", "running", true))).toEqual(["stop", "pause", "logs", "copy_id"]);
    expect(taskVerbIds(task("role", "sleeping", true))).toEqual(["stop", "resume", "logs", "copy_id"]);
    expect(taskVerbIds(task("agent", "done", true))).toEqual(["logs", "copy_id"]);
    expect(taskVerbIds(task("agent", "running", true, { jobId: "1" }))).toEqual(["stop", "pause", "logs", "copy_id"]);
    expect(taskVerbIds(task("job", "running", true))).toEqual(taskVerbIds(task("job", "running", false)));
    expect(taskVerbIds(task("teamup", "running", true))).toEqual(["stop", "pause", "run", "report", "logs", "copy_id"]);
  });

  test("queued, running and waiting share a row; failed and stopped share a row", () => {
    expect(STATES.map(verbPhase)).toEqual(["active", "active", "active", "sleeping", "done", "ended", "ended"]);
    for (const kind of TASK_KINDS) {
      expect(taskVerbIds(task(kind, "queued"))).toEqual(taskVerbIds(task(kind, "waiting")));
      expect(taskVerbIds(task(kind, "failed"))).toEqual(taskVerbIds(task(kind, "stopped")));
    }
  });

  test("across the whole table: known ids, no repeats, copy id last", () => {
    for (const row of everyTask()) {
      const ids = taskVerbIds(row);
      expect(ids.every((id) => VERB_IDS.includes(id))).toBe(true);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.at(-1)).toBe("copy_id");
    }
  });

  test("only live work can be stopped or paused; only ended work retried", () => {
    for (const row of everyTask()) {
      const ids = taskVerbIds(row);
      const live = LIVE.includes(row.state);
      expect(ids.includes("stop") && !live).toBe(false);
      expect(ids.includes("pause") && row.state === "sleeping").toBe(false);
      expect(ids.includes("resume") && row.state !== "sleeping").toBe(false);
      expect(ids.includes("retry") && live).toBe(false);
    }
  });

  test("live work with a cancel of its own can always be stopped", () => {
    const live = everyTask().filter((row) => LIVE.includes(row.state) && ["teamup", "loop", "workflow", "job"].includes(row.kind));
    expect(live.every((row) => taskVerbIds(row)[0] === "stop")).toBe(true);
    expect(taskVerbIds(task("iteration", "running"))).not.toContain("stop");
  });

  test("a kind this client does not know can only be copied", () => {
    expect(taskVerbs(task("portal", "running", true))).toEqual([{ id: "copy_id", label: "copy id" }]);
    expect(taskVerbs(task("__proto__", "running"))).toEqual([{ id: "copy_id", label: "copy id" }]);
    expect(taskVerbs(task("plan", "done"))).toEqual([{ id: "copy_id", label: "copy id" }]);
  });

  test("copy id names what it copies", () => {
    const label = (external?: VerbTask["external"]) => taskVerbs(task("job", "done", false, external)).at(-1)?.label;
    expect([label(), label({ venue: "rccs" }), label({ runId: "r" }), label({ jobId: "j", runId: "r" })]).toEqual(["copy id", "copy id", "copy run id", "copy job id"]);
  });
});
