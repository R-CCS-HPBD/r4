import { afterEach, describe, expect, it } from "vitest";

import { WorkflowErrorAlert } from "../../../src/workflows/components/WorkflowErrorAlert";
import { WorkflowClientError, WorkflowOwnerRefusal } from "../../../src/workflows/types";
import { cleanup, mount, one } from "../../helpers";

afterEach(cleanup);

describe("WorkflowErrorAlert", () => {
  it("turns grant_recommit_unsupported into read-existing/fresh-plan guidance", () => {
    const error = new WorkflowClientError(
      "grant_recommit_unsupported",
      "No second grant-backed commit was sent.",
      "use_existing_execution_or_plan_again",
    );
    const { container } = mount(<WorkflowErrorAlert error={error} />);
    const alert = one(container, '[role="alert"]');
    expect(alert.textContent).toContain("grant_recommit_unsupported");
    expect(alert.textContent).toContain("Open the run that already exists, or prepare a new run");
    expect(alert.textContent).toContain("nothing was sent a second time");
    expect(document.activeElement).toBe(alert);
  });

  it("renders a structured owner detail fully without substituting a summary", () => {
    const detail = { reason: "denied", exact: { nested: ["first", "second"], count: 2 } };
    const error = new WorkflowOwnerRefusal({
      status: 422,
      code: "workflows.schema_invalid",
      detail,
      body: "a different transport summary",
      responseBody: { detail },
      message: "summary only",
    });
    const { container } = mount(<WorkflowErrorAlert error={error} />);
    const alert = one(container, '[role="alert"]');
    expect(alert.textContent).toContain('"nested": [');
    expect(alert.textContent).toContain('"second"');
    expect(alert.textContent).toContain('"count": 2');
    expect(alert.textContent).not.toContain("a different transport summary");
  });
});
