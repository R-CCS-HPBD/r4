/**
 * Preparing, starting and watching a run (UX review 2026-12-30):
 * web-next-rubric-28 (Reject asks first and says the run ends),
 * web-next-persona-22 (readable status, an approval is acknowledged) and
 * web-next-rubric-27 (run, step, input folder: one word per thing).
 */

import { afterEach, describe, expect, it } from "vitest";

import { all, cleanup, click, one, typeInto } from "../helpers";
import type { ExpectedCall } from "./fixtures";
import {
  BUCKET,
  bucketListCall,
  commitBody,
  describeCall,
  DIGEST,
  EXECUTION_ID,
  executionBody,
  FakeTransport,
  JOB_ID,
  NAME,
  planBody,
  PROJECT,
  VERSION,
} from "./fixtures";
import { controlWords, JARGON, mountPage, selectValue, settle, visibleText } from "./page-helpers";

afterEach(cleanup);

const DECISION = `/gw/workflows/executions/${EXECUTION_ID}/steps/review/approve`;

function statusCall(payload: unknown): ExpectedCall {
  return { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}`, payload };
}

function waiting(): ExpectedCall {
  return statusCall(executionBody("running", "waiting_approval"));
}

function decision(approved: boolean, comment: string, payload: unknown): ExpectedCall {
  return { method: "POST", path: DECISION, body: { approved, comment }, payload };
}

function failedResultCalls(): ExpectedCall[] {
  const base = `/gw/workflows/executions/${EXECUTION_ID}`;
  return [
    { method: "GET", path: `${base}/manifest`, status: 404, code: "not_found" },
    { method: "GET", path: `${base}/outputs`, status: 404, code: "not_found" },
  ];
}

describe("Workflows page: rejecting a step asks first", () => {
  it("sends nothing on the first click, names the step and the run, and says the run ends", async () => {
    const transport = new FakeTransport([waiting()]);
    const { container } = await mountPage(transport, EXECUTION_ID);
    const gate = one(container, ".r4-workflow-review-gate");
    expect(gate.textContent).toContain("Reject ends the run; it cannot be resumed.");
    expect(gate.textContent).not.toContain("Only the owner-supported approve decision is sent");

    click(one(container, ".r4-workflow-reject"));
    await settle();

    expect(transport.calls).toHaveLength(1);
    const confirm = one(container, ".r4-workflow-gate-confirm");
    expect(confirm.textContent).toContain(`Reject step review of run ${EXECUTION_ID}?`);
    expect(confirm.textContent).toContain("The run ends and cannot be resumed.");
    expect(all(confirm, "button").map((button) => button.textContent)).toEqual(["Keep waiting", "Reject and end run"]);
    // The safe answer holds the focus; Approve is not on offer inside the question.
    expect(document.activeElement).toBe(one(container, ".r4-workflow-keep-waiting"));
    expect(all(container, ".r4-workflow-approve")).toHaveLength(0);
  });

  it("returns to the two choices on Keep waiting, with nothing sent", async () => {
    const transport = new FakeTransport([waiting()]);
    const { container } = await mountPage(transport, EXECUTION_ID);
    click(one(container, ".r4-workflow-reject"));
    await settle();
    click(one(container, ".r4-workflow-keep-waiting"));
    await settle();

    expect(transport.calls).toHaveLength(1);
    expect(all(container, ".r4-workflow-gate-confirm")).toHaveLength(0);
    expect(all(container, ".r4-workflow-approve")).toHaveLength(1);
    expect(document.activeElement).toBe(one(container, ".r4-workflow-reject"));
    expect(one(container, ".r4-workflow-execution-status").textContent).toContain("running");
  });

  it("sends the rejection only on the confirmation, says which decision the comment goes with, and acknowledges it", async () => {
    const transport = new FakeTransport([
      waiting(),
      decision(false, "wrong inputs", executionBody("failed", "rejected")),
      ...failedResultCalls(),
    ]);
    const { container } = await mountPage(transport, EXECUTION_ID);
    typeInto(one(container, "#r4-workflow-gate-comment") as HTMLTextAreaElement, "wrong inputs");
    expect(one(container, ".r4-workflow-approve").textContent).toBe("Approve and send comment");
    click(one(container, ".r4-workflow-reject"));
    await settle();
    expect(one(container, ".r4-workflow-gate-note").textContent).toBe("Your comment is sent with this rejection: “wrong inputs”");
    click(one(container, ".r4-workflow-reject-confirm"));
    await settle();

    expect(transport.calls[1]?.body).toEqual({ approved: false, comment: "wrong inputs" });
    expect(transport.calls.filter((call) => call.path === DECISION)).toHaveLength(1);
    const gate = one(container, ".r4-workflow-review-gate");
    expect(one(gate, "[role='status']").textContent).toBe("Rejected step review. The run has ended and cannot be resumed.");
    expect(one(container, ".r4-workflow-execution-status").textContent).toContain("failed");
  });

  it("makes Approve the main button and Reject a different, secondary one", async () => {
    const { container } = await mountPage(new FakeTransport([waiting()]), EXECUTION_ID);
    expect(one(container, ".r4-workflow-approve").classList.contains("r4-workflow-primary")).toBe(true);
    expect(one(container, ".r4-workflow-reject").classList.contains("r4-workflow-primary")).toBe(false);
    expect(one(container, ".r4-workflow-reject").classList.contains("r4-workflow-danger")).toBe(true);
    expect(one(container, ".r4-workflow-reject").textContent).toBe("Reject…");
  });
});

describe("Workflows page: a readable run", () => {
  it("shows progress as a share, times as times, and no raw null or boolean", async () => {
    const { container } = await mountPage(new FakeTransport([waiting()]), EXECUTION_ID);
    const status = one(container, ".r4-workflow-execution-status");
    expect(one(status, "h3").textContent).toBe(`Run ${EXECUTION_ID}: running`);
    expect(visibleText(status)).toContain("Progress25%");
    expect(visibleText(status)).toContain("Finishedno");
    expect(visibleText(status)).not.toContain("0.25");
    expect(visibleText(status)).not.toContain("false");
    // The job ID is a detail, not a second name for the run.
    expect(visibleText(status)).not.toContain(JOB_ID);
    expect(status.textContent).toContain(JOB_ID);

    const headers = all(container, ".r4-workflow-dag thead th").map((cell) => cell.textContent);
    expect(headers).toEqual(["Step", "Status", "Progress", "Started", "Finished", "Error"]);
    const review = all(container, ".r4-workflow-dag tbody tr")[0]!;
    const cells = [one(review, "th"), ...all(review, "td")].map((cell) => cell.textContent ?? "");
    expect(cells[0]).toBe("review");
    expect(cells[1]).toBe("waiting for approval");
    expect(cells[2]).toBe("0%");
    // started_at is seconds since the epoch: shown as a date and time, never as the bare number.
    expect(cells[3]).toBe(new Date(1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" }));
    expect(cells[3]).not.toBe("1");
    expect(cells[4]).toBe("not yet");
    expect(cells[5]).toBe("—");
    expect(one(container, ".r4-workflow-dag").textContent).not.toContain("null");
    expect(review.getAttribute("data-step-status")).toBe("waiting_approval");
  });

  it("acknowledges an approval in the gate's place and keeps the focus there", async () => {
    const transport = new FakeTransport([
      waiting(),
      decision(true, "", executionBody("running", "succeeded")),
      statusCall(executionBody("running", "succeeded")),
    ]);
    const { container } = await mountPage(transport, EXECUTION_ID);
    click(one(container, ".r4-workflow-approve"));
    await settle();

    const gate = one(container, ".r4-workflow-review-gate");
    expect(one(gate, "[role='status']").textContent).toBe("Approved step review. The run continues.");
    expect(all(gate, "form")).toHaveLength(0);
    expect(document.activeElement).toBe(gate);
    expect(transport.calls.filter((call) => call.path === DECISION)).toHaveLength(1);
  });

  it("reads the run again when Open run is pressed for the run already shown", async () => {
    const transport = new FakeTransport([waiting(), waiting()]);
    const { container } = await mountPage(transport, EXECUTION_ID);
    expect(transport.calls).toHaveLength(1);
    click(one(container, ".r4-workflow-resync-button"));
    await settle();
    expect(transport.calls).toHaveLength(2);
    expect(transport.remaining).toBe(0);
  });
});

describe("Workflows page: one word per thing from plan to run", () => {
  async function toPlan() {
    const parameters = { bucket: BUCKET, marker: "fixture" };
    const transport = new FakeTransport([
      describeCall(),
      bucketListCall(),
      bucketListCall(),
      { method: "POST", path: `/gw/workflows/${NAME}/plan`, body: { parameters, version: VERSION }, payload: planBody() },
      {
        method: "POST",
        path: `/gw/workflows/${NAME}/commit`,
        body: { signed: planBody().signed, digest: DIGEST, auto: false },
        payload: commitBody(),
      },
      waiting(),
    ]);
    const mounted = await mountPage(transport);
    click(one(mounted.container, ".r4-workflow-picker-choose"));
    await settle();
    return { ...mounted, transport };
  }

  it("prepares a run from an input folder and checks its plan in plain words", async () => {
    const { container, transport } = await toPlan();
    expect(controlWords(container)).toEqual(expect.arrayContaining(["Prepare run", "Input folder", "Create input folder"]));
    expect(controlWords(container).filter((word) => JARGON.test(word))).toEqual([]);

    selectValue(container, "#r4-workflow-bucket", BUCKET);
    typeInto(one(container, '[data-workflow-parameter="marker"]') as HTMLInputElement, "fixture");
    click(one(container, ".r4-workflow-plan-button"));
    await settle();

    const review = one(container, ".r4-workflow-plan-review");
    const words = controlWords(container);
    expect(words).toEqual(expect.arrayContaining(["Start run", "Discard and edit inputs", "Input folder", "Results folder", "Time limit"]));
    expect(words.filter((word) => JARGON.test(word))).toEqual([]);
    // Wire values and disclaimers are not the page's main text, but stay available.
    for (const wire of ["manual_commit", "user_account", "Covering grant", "not claimed", DIGEST]) {
      expect(visibleText(review)).not.toContain(wire);
      expect(review.textContent).toContain(wire);
    }
    expect(visibleText(review)).not.toMatch(/\bnull\b|\btrue\b|\bfalse\b/);
    // Start run says what it does, to what, before it is pressed.
    expect(one(review, ".r4-workflow-capability-sentence").textContent).toBe(
      `Start run submits ${NAME}@${VERSION} as a job on podman-staged for project ${PROJECT}. This page cannot stop a run once it has started.`,
    );
    expect(transport.jobMutationCalls).toEqual([]);

    click(one(container, ".r4-workflow-commit-button"));
    await settle();
    expect(transport.jobMutationCalls).toHaveLength(1);
    expect(one(container, ".r4-workflow-run-started").textContent).toBe(`Run started: ${EXECUTION_ID}. Its status is shown below.`);
    expect(controlWords(container).filter((word) => JARGON.test(word))).toEqual([]);
    expect(transport.remaining).toBe(0);
  });
});
