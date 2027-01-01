/**
 * The page of a job the agent started in this session (UX review
 * 2026-12-30, finding tui-next persona-12; review of 2026-12-31).
 *
 * Enter on the job's row of the Compute page opens the job viewer. Its
 * `stop` was the durable one (`/job cancel <id>`: the UMRS service, which
 * does not know the job), it had no `log`, and the page read
 * `attempts (0) no attempt yet / traces (0) traces could not be read` for a
 * job that has neither.
 */

import { describe, expect, test } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { QUESTIONS } from "../../src/shell2/menu/confirm";
import { SESSION_JOB_LOG, SESSION_JOB_NOTE, TRACES_UNREAD, isSessionJobReply, jobLines, jobView } from "../../src/shell2/viewers/render-job";
import { CONFIRM_MAX, RUN_KIND_VERBS, VERB_TIMEOUT_MS, jobStoppedText } from "../../src/shell2/viewers/run-verbs";
import type { JobView, ViewerState, ViewerTarget } from "../../src/shell2/viewers/types";
import type { ViewerVerb } from "../../src/shell2/viewers/verbs";

/** The row the companion's job manager answers (`job_manager.py`). */
const SESSION = { job: { id: "job-1", session_id: "s1", pid: 4242, status: "running", started_at: "2025-10-20T00:00:00Z", log_path: "/scratch/jobs/job-1.log", task_description: "train the picker" } };
/** The row the durable service answers (`bridge_server.py` `_durable_job`). */
const DURABLE = { job: { id: "77", job_id: "77", state: "running", status: "running", job_type: "step", project_id: "fx", attempts: [] } };
const TARGET: ViewerTarget = { kind: "job", sid: "s1", title: "job job-1", jobId: "job-1" };

function verbs(job: JobView | null): ViewerVerb[] {
  const state: ViewerState = { target: TARGET, load: job === null ? { phase: "loading" } : { phase: "ready", content: { kind: "job", job } }, scroll: 0, follow: false };
  return RUN_KIND_VERBS.job?.(state) ?? [];
}

describe("which job a get_job reply is", () => {
  test("the job manager's row is a session job; the durable service's is not, with or without attempts", () => {
    expect(isSessionJobReply(SESSION)).toBe(true);
    // The fixture's row (`ux-shell2-session-job.ts`) has the description alone.
    expect(isSessionJobReply({ job: { id: "job-1", status: "running", task_description: "train the picker", created_at: "2025-10-20T00:00:00Z" } })).toBe(true);
    expect(isSessionJobReply(DURABLE)).toBe(false);
    expect(isSessionJobReply({ job: { job_id: "77", status: "running", execution_id: "new" } })).toBe(false);
    expect(isSessionJobReply({})).toBe(false);
    expect(isSessionJobReply(null)).toBe(false);
  });
});

describe("the page of a session job", () => {
  test("says what the job is for and when it started; no attempts, no traces, no failed read", () => {
    const job = jobView("job-1", SESSION, undefined, undefined, { utcOffsetMin: 0 });
    expect(job).toMatchObject({ jobId: "job-1", status: "running", session: true, description: "train the picker", attempts: [], traces: [] });
    const shown = jobLines(job!, 100).map(rowText);
    expect(shown).toEqual(["job-1 · running", "train the picker", "started 2025-10-20 00:00", "", SESSION_JOB_NOTE, SESSION_JOB_LOG]);
    // 2026-12-31: the keys are named as keys, on a line that does not begin with a dot.
    expect(SESSION_JOB_LOG).toBe("press . then l to see the end of its output");
    expect(SESSION_JOB_NOTE).not.toContain(" . ");
    expect(shown.join("\n")).not.toContain(TRACES_UNREAD);
    expect(shown.join("\n")).not.toContain("attempts");
  });

  test("a narrow column wraps the words; a job with no description has no empty row for it", () => {
    const job = jobView("job-1", { job: { id: "job-1", status: "stopped", pid: 1 } }, undefined);
    const shown = jobLines(job!, 30).map(rowText);
    expect(shown[0]).toBe("job-1 · stopped");
    expect(shown[1]).toBe("");
    for (const row of shown) expect(row.length).toBeLessThanOrEqual(30);
    expect(shown.join(" ").replace(/\s+/gu, " ")).toContain(`${SESSION_JOB_NOTE} ${SESSION_JOB_LOG}`);
    for (const row of shown) expect(row.trimStart()).not.toStartWith(". ");
  });

  test("a durable job is drawn as before", () => {
    const job = jobView("77", DURABLE, undefined);
    expect(job?.session).toBeUndefined();
    expect(jobLines(job!, 100).map(rowText).join("\n")).toContain("attempts (0)");
  });
});

describe("the verbs of a session job's page", () => {
  const running = jobView("job-1", SESSION, undefined)!;

  test("log, stop and copy: stop is the companion's stop_job, asked once; never /job cancel", () => {
    const list = verbs(running);
    expect(list.map((verb) => verb.label)).toEqual(["log", "stop", "copy job id"]);
    expect(list[0]?.run).toEqual({ kind: "open", target: { sid: "s1", title: "job job-1", kind: "log", jobId: "job-1" } });
    const stop = list[1]!;
    expect(stop.confirm).toBe(QUESTIONS.stop_job);
    expect(stop.confirm!.length).toBeLessThanOrEqual(CONFIRM_MAX);
    expect(stop.run).toMatchObject({ kind: "rpc", method: "stop_job", params: { job_id: "job-1" }, reload: true, timeoutMs: VERB_TIMEOUT_MS });
    expect(JSON.stringify(list)).not.toContain("/job ");
  });

  test("the toast says what stop_job answered", () => {
    const run = verbs(running)[1]!.run;
    if (run.kind !== "rpc") throw new Error("stop is a bridge call");
    expect(run.said?.({ stopped: true, job_id: "job-1" })).toBe("job job-1 stopped");
    expect(run.said?.({ stopped: false, job_id: "job-1" })).toBe("job job-1 was not running: nothing was stopped");
    expect(jobStoppedText("job-1", undefined)).toBe("job job-1 was not running: nothing was stopped");
  });

  test("a job that ended has no stop and no retry; its log is still there", () => {
    for (const status of ["stopped", "failed", "completed"]) {
      const ended = jobView("job-1", { job: { ...SESSION.job, status } }, undefined)!;
      expect(verbs(ended).map((verb) => verb.label)).toEqual(["log", "copy job id"]);
    }
  });

  test("a durable job keeps its own stop", () => {
    const stop = verbs(jobView("77", DURABLE, undefined)).find((verb) => verb.id === "stop");
    expect(stop?.run).toEqual({ kind: "command", line: "/job cancel job-1" });
  });
});
