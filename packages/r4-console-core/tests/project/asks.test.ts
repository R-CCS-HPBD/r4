/** Real dual-wire approval evidence: canonical arguments plus the legacy card. */

import { describe, expect, test } from "bun:test";
import { createProjection } from "../../src/project";
import { replay, wire } from "./helpers";

const COMMAND = "python fit.py --all --write /protected/fit.csv\nchmod 600 /protected/fit.csv && echo COMMAND-TAIL-7f3a";
const DIFF = ["--- a/src/fit-policy.ts", "+++ b/src/fit-policy.ts", "@@ -1 +1 @@", '-let gate = "old";', '+let gate = "new"; // DIFF-TAIL-91c2'].join("\n");
const FENCED = { fenced: true, fence_reason: "protected path: per-call policy approval required", options: ["once", "reject"] };

function openApproval(tool: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}, requestId: string | number = 9) {
  const w = wire();
  w.init();
  w.turn("fx approval evidence");
  w.envelope("tool_call_start", { tool_call_id: `call_${tool}`, name: tool, args_summary: tool });
  w.event("tool_call", "", { name: tool, arguments: JSON.stringify(args), tool_call_id: `call_${tool}` });
  w.envelope("approval_request", { request_id: requestId, tool, description: "Apply the reviewed change?", arguments: args, ...FENCED });
  w.out({ approval_request: { id: requestId, tool, description: "Apply the reviewed change?", ...FENCED, ...extra } });
  return w;
}

describe("approval Ask wire evidence", () => {
  test("approval argument maps are prototype-free at creation and after a snapshot reset", () => {
    const fresh = createProjection();
    const w = wire();
    w.init();
    const { projection: reset } = replay(w.entries);
    for (const projection of [fresh, reset]) expect(Object.getPrototypeOf(projection.approvalArgs)).toBeNull();
  });

  test("the canonical multiline command, fence and per-call options survive; an agent label is not a child task id", () => {
    const w = openApproval("shell_exec", { command: COMMAND }, { agent: "reviewer" });
    w.in({ approval_response: { id: 9, decision: "once" } });
    w.in({ approval_response: { id: 9, decision: "reject" } });
    const { view, ops } = replay(w.entries);
    expect(view.asks.byId["approval:9"]).toMatchObject({
      kind: "approval",
      state: "answered",
      answer: "once",
      prompt: "Apply the reviewed change?",
      preview: COMMAND,
      reason: "protected path: per-call policy approval required",
      options: [
        { id: "once", label: "Yes, once" },
        { id: "reject", label: "No" },
      ],
    });
    expect(view.asks.byId["approval:9"]?.taskId).toBeUndefined();
    expect(ops.filter((op) => op.op === "ask.resolve")).toHaveLength(1);
  });

  test("the legacy server-computed file diff is the approval preview, not just the canonical path argument", () => {
    const args = { path: "src/fit-policy.ts", old_text: 'let gate = "old";', new_text: 'let gate = "new"; // DIFF-TAIL-91c2' };
    const w = openApproval("file_edit", args, { path: args.path, diff: DIFF });
    const { view } = replay(w.entries);
    expect(view.asks.byId["approval:9"]?.preview).toBe(DIFF);
  });

  test.each(["__proto__", "constructor"])("approval request id %s retains its arguments and resolves", (requestId) => {
    const w = openApproval("shell", { command: COMMAND }, {}, requestId);
    w.in({ approval_response: { id: requestId, decision: "once" } });
    const { view, ops } = replay(w.entries);
    expect(view.asks.byId[`approval:${requestId}`]).toMatchObject({
      state: "answered",
      answer: "once",
      preview: COMMAND,
    });
    expect(ops.filter((op) => op.op === "ask.resolve")).toHaveLength(1);
  });
});
