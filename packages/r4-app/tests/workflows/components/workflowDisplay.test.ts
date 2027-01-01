/** Readable run values (UX review 2026-12-30, web-next-persona-22, web-next-rubric-27). */

import { describe, expect, it } from "vitest";

import {
  workflowProgress,
  workflowSeconds,
  workflowStatus,
  workflowStepError,
  workflowTime,
  workflowYesNo,
} from "../../../src/workflows/components/workflowDisplay";
import { workflowErrorText } from "../../../src/workflows/components/workflowErrorText";
import { WorkflowClientError, WorkflowOwnerRefusal } from "../../../src/workflows/types";

function refusal(status: number, body: string, code: string | null = null): WorkflowOwnerRefusal {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    parsed = undefined;
  }
  return new WorkflowOwnerRefusal({ status, code, detail: undefined, body, responseBody: parsed, message: body });
}

describe("workflow display values", () => {
  it("shows progress as a share, never as a raw fraction or null", () => {
    expect(workflowProgress(0.25)).toBe("25%");
    expect(workflowProgress(0)).toBe("0%");
    expect(workflowProgress(1)).toBe("100%");
    expect(workflowProgress(null)).toBe("—");
  });

  it("shows a time as a local date and time and a missing one in words", () => {
    // Mid-year, so the year is the same in every time zone.
    const seconds = Date.UTC(2026, 5, 15, 12, 0, 0) / 1000;
    expect(workflowTime(seconds)).toContain("2026");
    expect(workflowTime(seconds)).not.toBe(String(seconds));
    expect(workflowTime(null, "not yet")).toBe("not yet");
  });

  it("writes states, booleans, errors and spans in words", () => {
    expect(workflowStatus("waiting_approval")).toBe("waiting for approval");
    expect(workflowStatus("running")).toBe("running");
    expect(workflowYesNo(false)).toBe("no");
    expect(workflowStepError(null)).toBe("—");
    expect(workflowStepError("exit 2")).toBe("exit 2");
    expect(workflowSeconds(7200)).toBe("7200 s (2 h)");
    expect(workflowSeconds(5400)).toBe("5400 s (1 h 30 min)");
    expect(workflowSeconds(0)).toBe("0 s");
  });
});

describe("workflow errors in plain words", () => {
  it("names the workflow that was not found and points at the list", () => {
    const text = workflowErrorText(refusal(404, '{"detail":"Workflow \'no_such\' not found"}', "not_found"), {
      action: "find",
      subject: "no_such@1.0.0",
    });
    expect(text.sentence).toBe("No workflow named no_such with that version was found.");
    expect(text.next).toContain("Pick one from the list");
  });

  it("says what to type for a reference without a version", () => {
    const error = new WorkflowClientError("immutable_version_required", "x");
    const text = workflowErrorText(error, { action: "find", subject: "fit" });
    expect(text.sentence).toBe("Type the workflow as name@version, for example fit@1.0.0.");
  });

  it("calls a 5xx or a proxy's HTML page a service that did not answer, with a step this page has", () => {
    const text = workflowErrorText(refusal(502, "<html><body><h1>502 Bad Gateway</h1></body></html>"), { action: "find" });
    expect(text.sentence).toBe("The workflow service did not answer.");
    expect(text.next).toBe("Wait a moment, then press Find workflow again.");
  });

  it("after a Start run that got no answer, names only steps this page has", () => {
    const text = workflowErrorText(refusal(502, "<html><body><h1>502 Bad Gateway</h1></body></html>"), { action: "start" });
    expect(text.sentence).toBe("The workflow service did not answer.");
    expect(text.next).toBe(
      "The run may or may not have started. If you have its run ID, open it under Open a run. " +
        "Otherwise press Discard and edit inputs and prepare the run again.",
    );
    // The page has no list of runs: it must not tell the user to "check".
    expect(text.next).not.toMatch(/check before/i);
  });

  it("keeps the client's internal wording out of the plain sentence for a code it has no words for", () => {
    const message = "The signed plan belongs to another session principal";
    const cases = [
      ["find", "This workflow could not be opened."],
      ["prepare", "The run could not be prepared."],
      ["start", "Starting the run did not work."],
      ["run", "This run could not be shown."],
    ] as const;
    for (const [action, sentence] of cases) {
      const text = workflowErrorText(new WorkflowClientError("plan_binding_mismatch", message), { action });
      expect(text.sentence).toBe(sentence);
      expect(text.sentence).not.toContain("signed");
      // The message is the only explanation, so the details are shown open.
      expect(text.recognised).toBe(false);
    }
  });

  it("says in the page's words what to do about another version and a missing input folder", () => {
    const mismatch = new WorkflowClientError("definition_binding_mismatch", "Describe answered fit@1.0.0, not fit@1.1.0");
    const other = workflowErrorText(mismatch, { action: "find", subject: "fit@1.1.0" });
    expect(other.sentence).toBe("The service answered with another version of this workflow.");
    expect(other.next).toBe("Pick the version from the list.");
    expect(other.recognised).toBe(true);

    const wire = "Choose one of your personal or provisioned buckets from GET /gw/buckets: x";
    for (const code of ["bucket_not_owned", "output_bucket_required"]) {
      const text = workflowErrorText(new WorkflowClientError(code, wire), { action: "prepare" });
      expect(text.sentence).toBe("Choose one of your input folders.");
      expect(text.recognised).toBe(true);
    }
  });

  it("keeps the form's own message for a field that is filled in wrongly", () => {
    const error = new WorkflowClientError("invalid_parameter_type", "Parameter steps must be an integer");
    const text = workflowErrorText(error, { action: "prepare" });
    expect(text.sentence).toBe("Parameter steps must be an integer");
    expect(text.recognised).toBe(true);
  });

  it("leaves a refusal it does not recognise to the service's own words, shown open", () => {
    const text = workflowErrorText(refusal(403, '{"detail":"quota exceeded"}'), { action: "prepare" });
    expect(text.recognised).toBe(false);
  });
});
