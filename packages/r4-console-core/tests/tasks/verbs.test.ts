/**
 * The verb table (plan section 2.6, "Verbs"): keyed by kind, state and
 * `steerable`, derived on the client, never carried in the contract.
 */

import { describe, expect, test } from "bun:test";

import { type VerbTask, GATE_ACTIVITY, VERB_IDS, gateActivity, runAtGate, runGateStep, taskVerbIds, taskVerbs, verbLine, verbPhase } from "../../src/tasks";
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
    expect(line("step", "running", false, { jobId: "468124" })).toBe("logs · traces · stop · copy job id");
    expect(line("workflow", "running", false, { runId: "wf-1" })).toBe("logs · traces · graph · results · stop · copy run id");
    expect(line("job", "running", false, { jobId: "468124" })).toBe("logs · stop · copy job id");
    // `.` on the role `experiment`, which carries job 468124 (plan 2.3 [80-D]).
    // 2026-12-24 (audit TEAM-8): a role can be talked to, in its own session.
    expect(line("role", "running", false, { jobId: "468124" })).toBe("logs · talk to this role · stop · copy job id");
  });

  test("the table, kind by kind", () => {
    const row = (kind: string) => (["running", "sleeping", "done", "failed"] as const).map((state) => taskVerbIds(task(kind, state)).join(" "));
    // 2026-12-25 (AGENT-1, AGENT-2): a sub-agent's facts and its raw events.
    expect(row("agent")).toEqual(Array(4).fill("logs details events copy_id"));
    expect(taskVerbIds({ ...task("agent", "running"), id: "planagent:r1:fit" })).toEqual(["logs", "copy_id"]);
    expect(row("role")).toEqual(["logs talk copy_id", "logs talk copy_id", "logs talk copy_id", "logs talk copy_id"]);
    expect(row("teamup")).toEqual(["logs run report tailor pause stop copy_id", "logs run report tailor resume stop copy_id", "logs report copy_id", "logs report copy_id"]);
    expect(row("loop")).toEqual(["logs pause stop copy_id", "logs resume stop copy_id", "logs copy_id", "logs copy_id"]);
    expect(row("iteration")).toEqual(["logs copy_id", "logs copy_id", "logs copy_id", "logs copy_id"]);
    // 2026-12-24 (audit WJ-03): `results` at every phase.
    expect(row("workflow")).toEqual(["logs traces dag results stop copy_id", "logs traces dag results stop copy_id", "logs traces dag results copy_id", "logs traces dag results copy_id"]);
    expect(row("step")).toEqual(["logs traces copy_id", "logs traces copy_id", "logs traces copy_id", "logs traces copy_id"]);
    expect(row("job")).toEqual(["logs stop copy_id", "logs stop copy_id", "logs copy_id", "logs retry copy_id"]);
  });

  test("a team-up steps one iteration and reports at any phase (classic Team detail r and o; G2)", () => {
    expect(line("teamup", "running")).toBe("logs · run iteration · report · tailor prompts · pause · stop · copy id");
    expect(line("teamup", "queued")).toBe("logs · run iteration · report · tailor prompts · pause · stop · copy id");
    expect(line("teamup", "sleeping")).toBe("logs · run iteration · report · tailor prompts · resume · stop · copy id");
    expect(line("teamup", "done")).toBe("logs · report · copy id");
  });

  test("a live team-up can have its prompts tailored; a role can be talked to at any phase; a plan run neither (TEAM-8, TEAM-9)", () => {
    expect(taskVerbIds(task("teamup", "done"))).not.toContain("tailor");
    expect(taskVerbIds(task("teamup", "running", false, { runId: "plan-1" }))).not.toContain("tailor");
    for (const state of STATES) expect(taskVerbIds(task("role", state))).toContain("talk");
    expect(everyTask().filter((row) => taskVerbIds(row).includes("talk")).every((row) => row.kind === "role")).toBe(true);
  });

  test("a TeamService plan run (team.runs, G8) stops while live and is read in every phase; never paused or stepped", () => {
    const plan = { runId: "plan-1" };
    expect(line("teamup", "running", false, plan)).toBe("logs · stop · copy run id");
    expect(line("teamup", "sleeping", false, plan)).toBe("logs · stop · copy run id");
    expect(line("teamup", "done", false, plan)).toBe("logs · copy run id");
    expect(line("teamup", "failed", false, plan)).toBe("logs · copy run id");
  });

  test("a loop can be paused and a paused loop resumed (`loops.pause`, `loops.resume`)", () => {
    expect(line("loop", "running")).toBe("logs · pause · stop · copy id");
    expect(line("loop", "sleeping")).toBe("logs · resume · stop · copy id");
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
      expect(taskVerbIds(task(kind, "running", false, job)).at(-2)).toBe("stop");
      expect(taskVerbIds(task(kind, "done", false, job))).not.toContain("stop");
    }
    expect(taskVerbIds(task("iteration", "running", false, job))).not.toContain("stop");
    expect(taskVerbIds(task("step", "running", true))).not.toContain("stop");
  });

  test("steerable adds stop and pause to a running agent or role, stop and resume to a sleeping one", () => {
    expect(taskVerbIds(task("agent", "running", true))).toEqual(["logs", "details", "events", "pause", "stop", "copy_id"]);
    expect(taskVerbIds(task("role", "sleeping", true))).toEqual(["logs", "talk", "resume", "stop", "copy_id"]);
    expect(taskVerbIds(task("agent", "done", true))).toEqual(["logs", "details", "events", "copy_id"]);
    expect(taskVerbIds(task("agent", "running", true, { jobId: "1" }))).toEqual(["logs", "details", "events", "pause", "stop", "copy_id"]);
    expect(taskVerbIds(task("job", "running", true))).toEqual(taskVerbIds(task("job", "running", false)));
    expect(taskVerbIds(task("teamup", "running", true))).toEqual(["logs", "run", "report", "tailor", "pause", "stop", "copy_id"]);
  });

  test("2026-12-24 (audit WJ-04): a step parked at a manual gate can be approved or rejected; no other step can", () => {
    const gate = { ...task("step", "waiting"), activity: GATE_ACTIVITY };
    expect(taskVerbIds(gate)).toEqual(["logs", "traces", "approve", "reject", "copy_id"]);
    expect(taskVerbs(gate).slice(2, 4)).toEqual([{ id: "approve", label: "approve gate" }, { id: "reject", label: "reject gate" }]);
    expect(taskVerbIds(task("step", "waiting"))).toEqual(["logs", "traces", "copy_id"]);
    expect(taskVerbIds({ ...task("step", "running"), activity: GATE_ACTIVITY })).not.toContain("approve");
    expect(taskVerbIds({ ...task("workflow", "waiting"), activity: GATE_ACTIVITY })).not.toContain("approve");
  });

  test("2026-12-25: a run parked at a gate is approved or rejected from its own row, and the verb names the step", () => {
    const run = { ...task("workflow", "waiting", false, { runId: "r1" }), activity: gateActivity("train") };
    expect(verbLine(taskVerbs(run))).toBe("logs · traces · graph · results · approve gate train · reject gate train · stop · copy run id");
    expect(runGateStep(run)).toBe("train");
    // The server may still say `running` while a step is parked; an ended run is at no gate.
    expect(taskVerbIds({ ...run, state: "running" })).toContain("approve");
    for (const state of ["done", "failed", "stopped"] as const) expect(runAtGate({ ...run, state })).toBe(false);
    // At a gate nobody named: it needs the user, but no step can be answered.
    expect(runAtGate({ ...run, activity: GATE_ACTIVITY })).toBe(true);
    expect(taskVerbIds({ ...run, activity: GATE_ACTIVITY })).not.toContain("approve");
  });

  test("2026-12-25: a menu that can read never opens on a verb that changes something, and stop is last before the copy", () => {
    const READS = ["logs", "traces", "dag", "results", "report"];
    for (const row of everyTask()) {
      const ids = taskVerbIds(row);
      if (ids.length > 1) expect(READS).toContain(ids[0]!);
      if (ids.includes("stop")) expect(ids.at(-2)).toBe("stop");
    }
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
    expect(live.every((row) => taskVerbIds(row).includes("stop"))).toBe(true);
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
