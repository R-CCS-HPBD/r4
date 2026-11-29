/**
 * Approval turns whose evidence exists only on the real dual wire: complete
 * arguments on the canonical envelope, then the legacy request with options,
 * the fence reason and (for a file edit) the server-computed unified diff.
 * Kept out of the rich recording so its existing goldens stay untouched.
 */

import type { TurnScript } from "./turns";

export const APPROVAL_COMMAND = [
  "python fit.py --all --write /protected/fit.csv",
  "echo COMMAND-REVIEW-2",
  "echo COMMAND-REVIEW-3",
  "echo COMMAND-REVIEW-4",
  "chmod 600 /protected/fit.csv && echo COMMAND-TAIL-7f3a",
].join("\n");

export const APPROVAL_DIFF = [
  "--- a/src/fit-policy.ts",
  "+++ b/src/fit-policy.ts",
  "@@ -1 +1 @@",
  '-let gate = "old";',
  '+let gate = "new"; // DIFF-TAIL-91c2',
].join("\n");

const FENCE_REASON = "protected path: per-call policy approval required";

export function commandApprovalEvidence(): TurnScript {
  return {
    steps: [
      {
        tool: {
          id: "call_approval_command",
          name: "shell_exec",
          args: { command: APPROVAL_COMMAND },
          result: "fit complete\nCOMMAND-TAIL-7f3a",
          approval: "Run the reviewed two-step fit pipeline?",
          fenceReason: FENCE_REASON,
        },
      },
    ],
    reply: "APPROVAL-COMMAND-EVIDENCE-END",
  };
}

export function diffApprovalEvidence(): TurnScript {
  return {
    steps: [
      {
        tool: {
          id: "call_approval_diff",
          name: "file_edit",
          args: { path: "src/fit-policy.ts", old_text: 'let gate = "old";', new_text: 'let gate = "new"; // DIFF-TAIL-91c2' },
          result: "Updated src/fit-policy.ts",
          approval: "Apply the reviewed fit-policy change?",
          approvalDiff: { path: "src/fit-policy.ts", diff: APPROVAL_DIFF },
          fenceReason: FENCE_REASON,
        },
      },
    ],
    reply: "APPROVAL-DIFF-EVIDENCE-END",
  };
}
