/**
 * A job the agent started in this session is not a Task (review of the UX
 * wave's slice 6, 2026-12-31; finding tui-next persona-12).
 *
 * Opening its page from Compute reads `get_job`, and every `get_job` reply
 * was folded into the Tasks sources. So Tasks listed the job, and the row's
 * `stop` sent the durable `/job cancel <id>`: the toast said `stopping job
 * job-1` and nothing stopped. The row is left out now; the durable job of
 * the same call is a Task as before.
 */

import { describe, expect, test } from "bun:test";
import { type TaskSources, taskIds } from "../../../r4-console-core/src/tasks/index";
import { tableGet } from "../../../r4-console-core/src/view/state";
import { verbCommand } from "../../src/shell2/menu/actions";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { foldReply, pollOps } from "../../src/shell2/tasks/poll";
import { JOB_SLASH } from "../../src/shell2/tasks/run-verb";
import { isSessionJobRow } from "../../src/shell2/tasks/session-job";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

/** The job manager's row (`r4/src/r4/companion/job_manager.py`). */
const SESSION_ROW = { id: "job-1", pid: 4242, status: "running", started_at: "2025-10-20T00:00:00Z", log_path: "/tmp/job-1.log", task_description: "train the picker" };
const DURABLE_ROW = { job_id: "77", status: "running", job_type: "workflow_execution", attempts: [] };
const GET_JOB = { method: "get_job" };

describe("which row is the job manager's", () => {
  test("the job manager's fields, and no attempts", () => {
    expect(isSessionJobRow(SESSION_ROW)).toBe(true);
    expect(isSessionJobRow({ id: "job-1", status: "running", task_description: "train the picker" })).toBe(true);
    expect(isSessionJobRow(DURABLE_ROW)).toBe(false);
    expect(isSessionJobRow({ ...SESSION_ROW, attempts: [] })).toBe(false);
    expect(isSessionJobRow({ job_id: "77", status: "running" })).toBe(false);
    for (const other of [null, undefined, "job-1", [SESSION_ROW]]) expect(isSessionJobRow(other)).toBe(false);
  });
});

describe("the Tasks sources and a session job", () => {
  test("its get_job reply adds no job: no Task whose stop would be /job cancel", () => {
    const sources: TaskSources = {};
    const after = foldReply(sources, GET_JOB, { job: SESSION_ROW });
    expect(after).toBe(sources);
    expect(pollOps(undefined, "s1", after, 0)).toEqual([]);
  });

  test("a durable job's reply is folded as before, and its stop is the durable cancel", () => {
    const after = foldReply({}, GET_JOB, { job: DURABLE_ROW });
    expect(after.jobs?.map((job) => job.id)).toEqual(["77"]);
    const task = pollOps(undefined, "s1", after, 0).find((op) => op.task.id === taskIds.job("77"))?.task;
    expect(task).toBeDefined();
    const stop = verbCommand({ id: task!.id, sessionId: "s1", kind: "job", state: "running", steerable: false }, "stop");
    expect(stop).toEqual({ kind: "adapter", action: "cancelJob", id: "77", done: "stopping job 77" });
    expect(JOB_SLASH.cancelJob).toBe("/job cancel");
  });

  test("a durable job already listed is not replaced by a session row of the same id", () => {
    const listed = foldReply({}, GET_JOB, { job: DURABLE_ROW });
    expect(foldReply(listed, GET_JOB, { job: { ...SESSION_ROW, id: "77" } })).toBe(listed);
  });
});

describe("the running console", () => {
  async function started() {
    const bridge = new FakeBridge();
    bridge.initResult = initResult();
    const runtime = new SessionRuntime({ bridge, now: () => 1_760_000_000_000 });
    await runtime.start();
    await settle();
    const read = async (jobId: string, reply: unknown): Promise<void> => {
      const done = runtime.request("get_job", { job_id: jobId });
      await settle();
      bridge.requests.findLast((made) => made.method === "get_job" && made.params.job_id === jobId)?.resolve(reply);
      await done;
      await settle();
    };
    const jobTask = (jobId: string) => tableGet(runtime.view().tasks, taskIds.job(jobId));
    return { runtime, read, jobTask };
  }

  test("reading a session job (its page, /job <id>) lists nothing in Tasks; reading a durable one does", async () => {
    const app = await started();
    await app.read("job-1", { job: SESSION_ROW });
    expect(app.jobTask("job-1")).toBeUndefined();
    expect(app.runtime.jobRow("job-1")).toBeUndefined();
    await app.read("77", { job: DURABLE_ROW });
    expect(app.jobTask("77")?.kind).toBe("job");
  });
});
