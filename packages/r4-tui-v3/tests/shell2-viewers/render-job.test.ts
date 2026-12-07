/** The job viewer (shell2 parity J2, 2026-12-04; src/shell2/viewers/render-job.ts). */

import { describe, expect, test } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { NO_ATTEMPTS, TRACES_MAX, TRACES_UNREAD, jobLines, jobView } from "../../src/shell2/viewers/render-job";

const JOB = {
  job: {
    job_id: "fx-job-1",
    status: "running",
    job_type: "step",
    attempts: [{ attempt_no: 1, status: "running", backend: "slurm", started_at: "00:00:02", ended_at: null, detail: "on fx-node-01" }],
  },
};

describe("jobView and jobLines", () => {
  test("the head, one row per attempt, then the traces", () => {
    const job = jobView("fx-job-1", JOB, { traces: [{ step_name: "fit", status: "running", duration_ms: 12_000 }] });
    expect(job).toEqual({
      jobId: "fx-job-1",
      status: "running",
      type: "step",
      attempts: [{ no: "1", status: "running", backend: "slurm", startedAt: "00:00:02", endedAt: "", detail: "on fx-node-01" }],
      traces: ["fit · running 12s"],
    });
    expect(jobLines(job!, 100).map(rowText)).toEqual([
      "fx-job-1 · running · step",
      "",
      "attempts (1)",
      "  ⠋ attempt 1 · running · slurm · 00:00:02 · on fx-node-01",
      "",
      "traces (1)",
      "  fit · running 12s",
    ]);
  });

  test("no attempt, unreadable traces, a capped trace list; not a job reply: null", () => {
    const bare = jobView("j", { job: { job_id: "j", status: "queued" } }, undefined)!;
    expect(jobLines(bare, 80).map(rowText)).toContain(`  ${NO_ATTEMPTS}`);
    expect(jobLines(bare, 80).map(rowText)).toContain(`  ${TRACES_UNREAD}`);
    const many = { traces: Array.from({ length: 30 }, (_, i) => ({ step: `s${i}`, status: "ok" })) };
    expect(jobView("j", JOB, many)?.traces).toHaveLength(TRACES_MAX);
    expect(jobView("j", { nope: 1 }, undefined)).toBeNull();
  });
});
