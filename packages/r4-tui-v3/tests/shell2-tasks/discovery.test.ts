/** Restart discovery projections for the real raw owner-list bridge verbs;
 * the runtime pagination tests live beside this pure projection coverage. */

import { describe, expect, test } from "bun:test";

import { type TaskSources, taskIds } from "../../../r4-console-core/src/tasks/index";
import { applyOps, sessionView } from "../../../r4-console-core/src/view/index";
import {
  detailRequests,
  foldDurableJobs,
  foldReply,
  foldWorkflowExecutions,
  pollOps,
} from "../../src/shell2/tasks/poll";
import { POLL_TIMEOUT_MS } from "../../src/shell2/tasks/types";
import { Log, NOW, fold } from "./fixtures";

const RUN = {
  execution_id: "wf-restarted",
  workflow_name: "restartable-fit",
  status: "running",
  submitted_at: 1_795_000_000,
  started_at: 1_795_000_001,
  durable_job_id: "job-restarted",
};
const JOB = {
  job_id: "job-restarted",
  job_type: "workflow_execution",
  status: "running",
  created_at: "2026-11-28T00:00:00Z",
  updated_at: "2026-11-28T00:00:01Z",
};

function req(method: string, params: Record<string, string | number> = {}) {
  return { method, params, timeoutMs: POLL_TIMEOUT_MS };
}

function discovered(): TaskSources {
  const workflows = foldWorkflowExecutions({}, { executions: [RUN] });
  return foldDurableJobs(workflows, { jobs: [JOB] });
}

describe("A105 workflow execution projection", () => {
  test("stable execution ids deduplicate list rows and retain detail rows", () => {
    const first = foldWorkflowExecutions({}, { executions: [RUN, RUN] });
    expect(first.workflows).toHaveLength(1);
    expect(detailRequests(first)).toEqual([req("workflow.detail", { execution_id: RUN.execution_id })]);

    const detailed = foldReply(first, req("workflow.detail"), {
      execution: { ...RUN, steps: [{ name: "fit", status: "running" }] },
    });
    const next = foldWorkflowExecutions(detailed, { executions: [{ ...RUN, status: "succeeded" }] });
    expect(foldReply({}, req("workflow.executions.list"), { status: "ok", count: 1, executions: [RUN], next_cursor: null }).workflows).toEqual([RUN]);
    expect(next.workflows).toHaveLength(1);
    expect(next.workflows?.[0]).toMatchObject({
      execution_id: RUN.execution_id,
      status: "succeeded",
      durable_job_id: RUN.durable_job_id,
      steps: [{ name: "fit", status: "running" }],
    });
    const ops = pollOps(undefined, "s1", next, NOW);
    expect(ops.find((op) => op.task.id === taskIds.workflow(RUN.execution_id))?.task.state).toBe("done");
    expect(detailed.workflows?.[0]?.status).toBe("running");
  });

  test("malformed or summary-only replies do not erase the last good list", () => {
    const sources = discovered();
    expect(foldWorkflowExecutions(sources, null)).toBe(sources);
    expect(foldWorkflowExecutions(sources, { summary: { total: 0 } })).toBe(sources);
    expect(foldWorkflowExecutions(sources, { executions: "denied" })).toBe(sources);
    expect(foldWorkflowExecutions(sources, { executions: [], next_cursor: "more" })).toBe(sources);
  });
});

describe("durable job projection", () => {
  test("normalizes owner list/detail fields and polls the existing get_job RPC once", () => {
    const listed = foldDurableJobs({}, { jobs: [JOB, JOB] });
    expect(listed.jobs).toMatchObject([{
      id: JOB.job_id,
      type: JOB.job_type,
      status: "running",
      createdAt: JOB.created_at,
      updatedAt: JOB.updated_at,
    }]);
    expect(detailRequests(listed)).toEqual([req("get_job", { job_id: JOB.job_id })]);

    const detailed = foldReply(listed, req("get_job"), { job: { ...JOB, status: "completed" } });
    expect(detailed.jobs).toHaveLength(1);
    expect(detailed.jobs?.[0]?.status).toBe("completed");
    expect(detailRequests(detailed)).toEqual([]);
    expect(listed.jobs?.[0]?.status).toBe("running");
  });

  test("raw durable fields survive normalization and the real list fold", () => {
    const raw = {
      ...JOB,
      project_id: "example",
      spec: { kind: "workflow", payload: { retain: true } },
      attempts: [{ attempt_id: "attempt-1", status: "running" }],
    };
    const listed = foldReply({}, req("jobs.durable.list"), { jobs: [raw], total: 1, next_cursor: null });
    expect(listed.jobs).toHaveLength(1);
    expect(listed.jobs?.[0]).toMatchObject({
      id: JOB.job_id,
      job_id: JOB.job_id,
      project_id: "example",
      spec: raw.spec,
      attempts: raw.attempts,
    });
  });

  test("malformed job replies leave both executions and jobs intact", () => {
    const sources = discovered();
    expect(foldDurableJobs(sources, undefined)).toBe(sources);
    expect(foldDurableJobs(sources, { jobs: "denied" })).toBe(sources);
    expect(foldDurableJobs(sources, { jobs: [], next_cursor: "more" })).toBe(sources);
    expect(foldReply(sources, req("get_job"), { job: { status: "failed" } })).toBe(sources);
  });
});

describe("workflow/job Tasks", () => {
  test("a durable job is one child of its execution, never a second root", () => {
    const state = fold(new Log("s1"));
    const ops = pollOps(sessionView(state, "s1"), "s1", discovered(), NOW);
    const runOps = ops.filter((op) => op.task.id === taskIds.workflow(RUN.execution_id));
    const jobOps = ops.filter((op) => op.task.id === taskIds.job(JOB.job_id));
    expect(runOps).toHaveLength(1);
    expect(jobOps).toHaveLength(1);
    expect(runOps[0]?.task.external).toEqual({ runId: RUN.execution_id });
    expect(jobOps[0]?.task.parentId).toBe(taskIds.workflow(RUN.execution_id));

    const after = applyOps(state, ops);
    expect(pollOps(sessionView(after, "s1"), "s1", discovered(), NOW + 1)).toEqual([]);
  });

  test("finished owner rows map to core states", () => {
    const sources = foldDurableJobs({}, { jobs: [
      { ...JOB, job_id: "planned", status: "planned" },
      { ...JOB, job_id: "done", status: "completed" },
      { ...JOB, job_id: "failed", status: "failed" },
      { ...JOB, job_id: "cancelled", status: "cancelled" },
      { ...JOB, job_id: "all-complete", status: "all_complete" },
    ] });
    const ops = pollOps(undefined, "s1", sources, NOW);
    const states = Object.fromEntries(ops.map((op) => [op.task.id, op.task.state]));
    expect(states).toMatchObject({
      [taskIds.job("planned")]: "queued",
      [taskIds.job("done")]: "done",
      [taskIds.job("failed")]: "failed",
      [taskIds.job("cancelled")]: "stopped",
      [taskIds.job("all-complete")]: "done",
    });
    expect(detailRequests(sources)).toEqual([req("get_job", { job_id: "planned" })]);
  });

  test("a never-completed inventory read has no disappearance authority", () => {
    const state = fold(new Log("s1"));
    const after = applyOps(state, pollOps(sessionView(state, "s1"), "s1", discovered(), NOW));
    const partial = foldWorkflowExecutions({}, { executions: [], next_cursor: "unsupported-or-partial" });
    expect(pollOps(sessionView(after, "s1"), "s1", partial, NOW + 1)).toEqual([]);
  });

  test("rows that disappear from complete owner lists stop instead of remaining live", () => {
    const state = fold(new Log("s1"));
    const after = applyOps(state, pollOps(sessionView(state, "s1"), "s1", discovered(), NOW));
    let removed = foldWorkflowExecutions(discovered(), { executions: [] });
    removed = foldDurableJobs(removed, { jobs: [] });
    const ops = pollOps(sessionView(after, "s1"), "s1", removed, NOW + 1);
    expect(ops.filter((op) => op.task.id === taskIds.workflow(RUN.execution_id))[0]?.task.state).toBe("stopped");
    expect(ops.filter((op) => op.task.id === taskIds.job(JOB.job_id))[0]?.task.state).toBe("stopped");
  });
});
