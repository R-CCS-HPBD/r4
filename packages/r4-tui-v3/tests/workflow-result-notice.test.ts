/** Native result notices count every manifest page, not only the current one. */
import { describe, expect, test } from "bun:test";
import { workflowResultsNotice } from "../src/lib/workflow-result-notice";

const outputs = Array.from({ length: 10 }, (_, index) => ({
  bucket: "research-results",
  key: `executions/exec-123/output-${index}.json`,
}));

describe("workflow result notice", () => {
  test("counts every manifest page in the work-pane notice", () => {
    const manifest = {
      execution_id: "exec-1234567890",
      outputs,
      outputs_total: 250,
      verification: { status: "verified" },
    };

    expect(workflowResultsNotice(manifest)).toContain("results exec-1234567: 250 outputs");
    expect(workflowResultsNotice({ execution_id: "exec-1234567890", outputs })).toContain(
      "results exec-1234567: 10 outputs",
    );
  });
});
