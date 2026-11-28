/** Lane UX-S4, the mount: a verb's command reaches the one port that runs it. */

import { describe, expect, test } from "bun:test";

import { JOBS_NOT_WIRED, type VerbPort, runVerb } from "../../src/shell2/tasks/run-verb";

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
    runVerb({ kind: "adapter", action: "cancelJob", id: "468124", done: "stopping job 468124" }, p);
    runVerb({ kind: "refused", reason: "pause is not wired for a job yet" }, p);
    expect(calls).toEqual([
      "copy 468124",
      "toast copied 468124",
      "enter job:468124",
      "toast the DAG is not in this preview yet (lane UX-S6b)",
      "toast traces is not in this preview yet (lane UX-S6b)",
      `toast ${JOBS_NOT_WIRED}`,
      "toast pause is not wired for a job yet",
    ]);
  });
});
