/** Lane UX-S4, the mount: a verb's command reaches the one port that runs it. */

import { describe, expect, test } from "bun:test";

import { type VerbPort, firstOutputLine, noViewer, runVerb } from "../../src/shell2/tasks/run-verb";

function port(reply: Promise<unknown> = Promise.resolve({})) {
  const calls: string[] = [];
  const p: VerbPort = {
    request: (method, params) => {
      calls.push(`request ${method} ${JSON.stringify(params)}`);
      return reply;
    },
    toast: (text) => calls.push(`toast ${text}`),
    copy: (text) => calls.push(`copy ${text}`),
    enter: (taskId) => calls.push(`enter ${taskId}`),
  };
  return { p, calls };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("runVerb", () => {
  test("an RPC is sent; its toast comes when it answered", async () => {
    const { p, calls } = port();
    runVerb({ kind: "rpc", method: "teamup.cancel", params: { session_id: "t1" }, done: "stopping the team-up" }, p);
    expect(calls).toEqual(['request teamup.cancel {"session_id":"t1"}']);
    await tick();
    expect(calls.at(-1)).toBe("toast stopping the team-up");
  });

  test("2026-12-24: an RPC's flags are sent as booleans beside its parameters (workflow.approve_gate)", async () => {
    const { p, calls } = port();
    runVerb({ kind: "rpc", method: "workflow.approve_gate", params: { execution_id: "r", step_name: "train" }, flags: { approved: false }, done: "rejected train" }, p);
    expect(calls).toEqual(['request workflow.approve_gate {"execution_id":"r","step_name":"train","approved":false}']);
    await tick();
    expect(calls.at(-1)).toBe("toast rejected train");
  });

  test("a failed RPC says so in one line", async () => {
    const { p, calls } = port(Promise.reject(new Error("unknown session\ntraceback")));
    runVerb({ kind: "rpc", method: "loops.stop", params: { loop_id: "l" }, done: "stopping the loop" }, p);
    await tick();
    expect(calls.at(-1)).toBe("toast loops.stop failed: unknown session");
  });

  test("copy, logs, the later viewers, jobs and refusals", () => {
    const { p, calls } = port();
    runVerb({ kind: "copy", text: "468124", done: "copied 468124" }, p);
    runVerb({ kind: "view", view: "logs", taskId: "job:468124" }, p);
    runVerb({ kind: "view", view: "dag", taskId: "workflow:w" }, p);
    runVerb({ kind: "view", view: "traces", taskId: "role:x" }, p);
    runVerb({ kind: "refused", reason: "pause is not wired for a job yet" }, p);
    expect(calls).toEqual([
      "copy 468124",
      "toast copied 468124",
      "enter job:468124",
      // 2026-12-24: the toast named a lane (`not in this preview yet (lane UX-S6b)`).
      `toast ${noViewer("dag")}`,
      `toast ${noViewer("traces")}`,
      "toast pause is not wired for a job yet",
    ]);
  });
});

describe("runVerb: a durable job's stop and retry (shell2 parity J1, 2026-12-04)", () => {
  const output = (text: string) => ({ handled: true, output: [{ kind: "info", text: "" }, { kind: "system", text }] });

  test("stop sends the companion's /job cancel and toasts the first line it printed", async () => {
    const { p, calls } = port(Promise.resolve(output("cancel requested for fx-job-1\n(state: cancelling)")));
    runVerb({ kind: "adapter", action: "cancelJob", id: "fx-job-1", done: "stopping job fx-job-1" }, p);
    expect(calls).toEqual(["toast stopping job fx-job-1", 'request dispatch_slash_command {"command":"/job cancel fx-job-1"}']);
    await tick();
    expect(calls.at(-1)).toBe("toast cancel requested for fx-job-1 (state: cancelling)");
    expect(calls.join("\n")).not.toContain("classic shell");
  });

  test("retry sends /job retry; a silent reply keeps the verb's words, a failure says which command", async () => {
    const quiet = port(Promise.resolve({ handled: false, output: [] }));
    runVerb({ kind: "adapter", action: "retryJob", id: "77", done: "retrying job 77" }, quiet.p);
    await tick();
    expect(quiet.calls).toEqual(["toast retrying job 77", 'request dispatch_slash_command {"command":"/job retry 77"}', "toast retrying job 77"]);
    const failed = port(Promise.reject(new Error("bridge down\ntrace")));
    runVerb({ kind: "adapter", action: "cancelJob", id: "77", done: "stopping job 77" }, failed.p);
    await tick();
    expect(failed.calls.at(-1)).toBe("toast /job cancel failed: bridge down");
  });

  test("firstOutputLine reads only text lines off the wire", () => {
    expect(firstOutputLine({ output: [{ text: "  a\nb " }] })).toBe("a b");
    expect([firstOutputLine(null), firstOutputLine({ output: "x" }), firstOutputLine({ output: [{ text: 3 }, null] })]).toEqual(["", "", ""]);
  });

  test("a report opens a viewer when the port has one, else says it is not here", () => {
    const { p, calls } = port();
    runVerb({ kind: "view", view: "report", taskId: "teamup:t" }, { ...p, view: (view, taskId) => (calls.push(`view ${view} ${taskId}`), true) });
    runVerb({ kind: "view", view: "report", taskId: "teamup:t" }, p);
    expect(calls).toEqual(["view report teamup:t", `toast ${noViewer("report")}`]);
    // No lane name, no plan id, no "preview" in what a user reads.
    for (const view of ["dag", "traces", "report", "results"]) expect(noViewer(view)).not.toMatch(/lane|preview|UX-/u);
    expect(noViewer("dag")).toBe("nothing to show for the graph of this task: Enter opens what it has");
  });
});
