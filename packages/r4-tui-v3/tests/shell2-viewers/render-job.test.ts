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
      // 2026-12-24 (WJ-08): the attempts made, with no limit named.
      facts: [{ label: "attempts", value: "1" }],
    });
    expect(jobLines(job!, 100).map(rowText)).toEqual([
      "fx-job-1 · running · step",
      "attempts 1",
      "",
      "attempts (1)",
      "  ⠋ attempt 1 · running · slurm · 00:00:02 · on fx-node-01",
      "",
      "traces (1)",
      "  fit · running 12s",
    ]);
  });

  test("2026-12-25: an attempt's times are local, the day once; a stopped job reads stopped", () => {
    const attempt = (started_at: string, ended_at: string) => ({ attempt_no: 1, status: "cancelled", backend: "slurm", started_at, ended_at });
    const attempts = [attempt("2026-12-04T09:00:12.345Z", "2026-12-04T09:40:00Z"), attempt("2026-12-04T23:50:00Z", "2026-12-05T00:10:00Z")];
    const job = jobView("fx-job-1", { job: { ...JOB.job, status: "cancelled", attempts } }, { traces: [] });
    const rows = jobLines(job!, 120).map(rowText);
    expect(rows[0]).toBe("fx-job-1 · stopped · step");
    expect(rows.filter((row) => row.includes("attempt 1"))).toEqual([
      "  ■ attempt 1 · stopped · slurm · 2026-12-04 09:00 → 09:40",
      "  ■ attempt 1 · stopped · slurm · 2026-12-04 23:50 → 2026-12-05 00:10",
    ]);
  });

  test("2026-12-24: a row wider than the column wraps under its words; it was cut with an ellipsis", () => {
    const job = jobView("fx-job-1", JOB, { traces: [{ step_name: "fit", status: "running", duration_ms: 12_000 }] });
    const rows = jobLines(job!, 30).map(rowText);
    for (const row of rows) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(30);
    expect(rows.join("\n")).not.toContain("…");
    expect(rows.join(" ").replace(/\s+/g, " ")).toContain("attempt 1 · running · slurm · 00:00:02 · on fx-node-01");
    // A later row of one attempt hangs under its words, not under its glyph.
    expect(rows.some((row) => row.startsWith("    ") && row.trim().length > 0)).toBe(true);
  });

  test("no attempt, unreadable traces, a capped trace list; not a job reply: null", () => {
    const bare = jobView("j", { job: { job_id: "j", status: "queued" } }, undefined)!;
    expect(jobLines(bare, 80).map(rowText)).toContain(`  ${NO_ATTEMPTS}`);
    expect(jobLines(bare, 80).map(rowText)).toContain(`  ${TRACES_UNREAD}`);
    const many = { traces: Array.from({ length: 30 }, (_, i) => ({ step: `s${i}`, status: "ok" })) };
    expect(jobView("j", JOB, many)?.traces).toHaveLength(TRACES_MAX);
    expect(jobView("j", { nope: 1 }, undefined)).toBeNull();
  });

  test("WJ-08 (2026-12-24): the facts of the durable list row, the reason and the run the job belongs to", () => {
    const listed = {
      job_id: "fx-job-1",
      project_id: "fx",
      user_id: "fx-user",
      venue: "fx-hpc",
      priority: 5,
      desired_max_attempts: 3,
      restart_policy: "on_failure",
      ttl_seconds: 7200,
      remaining_alive_seconds: 5400,
      next_run_at: "2026-12-04T10:30:00Z",
      execution_id: "fxwf-run-0001",
      spec: { step_name: "train" },
      created_at: "2026-12-04T09:00:00Z",
      status: "queued",
    };
    const reply = { job: { ...JOB.job, status: "failed", terminal_reason: "node failure on fx-node-01" } };
    const job = jobView("fx-job-1", reply, null, listed, { utcOffsetMin: 540 })!;
    // The reply's own fields win over the list row's.
    expect(job.status).toBe("failed");
    expect(job.facts).toEqual([
      { label: "project", value: "fx" },
      { label: "runs on", value: "fx-hpc" },
      { label: "by", value: "fx-user" },
      { label: "priority", value: "5" },
      { label: "attempts", value: "1/3" },
      { label: "restart", value: "on_failure" },
      { label: "time left", value: "1h30m" },
      { label: "next run", value: "2026-12-04 19:30" },
      { label: "created", value: "2026-12-04 18:00" },
    ]);
    expect(job).toMatchObject({ executionId: "fxwf-run-0001", step: "train", reason: "node failure on fx-node-01" });
    const rows = jobLines(job, 80).map(rowText);
    expect(rows.slice(0, 6)).toEqual([
      "fx-job-1 · failed · step",
      "node failure on fx-node-01",
      "project fx · runs on fx-hpc · by fx-user · priority 5 · attempts 1/3",
      "  restart on_failure · time left 1h30m · next run 2026-12-04 19:30",
      "  created 2026-12-04 18:00",
      "of run fxwf-run-0001 · step train",
    ]);
    // The whole allowance when the row has no time left; no list row: what get_job answers alone.
    expect(jobView("j", JOB, null, { ttl_seconds: 600 })?.facts).toContainEqual({ label: "ttl", value: "10m" });
    expect(jobView("j", JOB, null)?.executionId).toBeUndefined();
  });

  test("2026-12-31 (ADR-139 D-5): a cancelled job says how far its cancel got, under the head", () => {
    const cancelled = (cancel_state?: string) => jobView("fx-job-1", { job: { ...JOB.job, status: "cancelled", ...(cancel_state === undefined ? {} : { cancel_state }) } }, { traces: [] })!;
    const pending = cancelled("cancel_acknowledged");
    expect(pending.cancel).toBe("The scheduler accepted the cancel; the end of the work is not confirmed yet, so it may still be running.");
    expect(jobLines(pending, 120).map(rowText).slice(0, 3)).toEqual([
      "fx-job-1 · stopped · step",
      "The scheduler accepted the cancel; the end of the work is not confirmed yet, so it may still be running.",
      "attempts 1",
    ]);
    expect(jobLines(cancelled("cancel_requested"), 120).map(rowText)[1]).toBe("Cancel requested; the work may still be running.");
    expect(jobLines(cancelled("cancelled"), 120).map(rowText)[1]).toBe("Cancelled.");
    // A narrow column wraps the sentence; nothing is cut.
    const narrow = jobLines(pending, 30).map(rowText);
    for (const row of narrow) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(30);
    expect(narrow.join(" ").replace(/\s+/g, " ")).toContain("so it may still be running.");
    // No state (nobody cancelled it, an older server or bridge): no row, no field.
    const silent = cancelled();
    expect(silent.cancel).toBeUndefined();
    expect(jobLines(silent, 120).map(rowText).slice(0, 2)).toEqual(["fx-job-1 · stopped · step", "attempts 1"]);
    // The list row cannot supply a state: only the job read knows it.
    expect(jobView("fx-job-1", { job: { ...JOB.job, cancel_state: "" } }, null)?.cancel).toBeUndefined();
  });
});
