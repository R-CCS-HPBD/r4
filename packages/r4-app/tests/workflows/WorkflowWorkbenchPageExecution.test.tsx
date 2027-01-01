import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AppEnv } from "../../src/env";
import type { AuthSession } from "../../src/types";
import { WorkflowWorkbenchPage } from "../../src/workflows/WorkflowWorkbenchPage";
import type {
  WorkflowTransport,
  WorkflowTransportRequest,
  WorkflowTransportResponse,
} from "../../src/workflows/types";
import { all, cleanup, click, mount, one, typeInto } from "../helpers";
import type { ExpectedCall } from "./fixtures";
import {
  declaredOutputsBody,
  EXECUTION_ID,
  executionBody,
  FakeTransport,
  LIST_PATH,
  PROJECT,
  PRINCIPAL,
  resultsBody,
  workflowListBody,
} from "./fixtures";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function session(user = PRINCIPAL, project = PROJECT): AuthSession {
  return {
    user,
    email: "",
    admin: false,
    project,
    memberships: [project],
    membershipMode: "local",
    expiresAt: null,
    local: true,
  };
}

function env(): AppEnv {
  return {
    fetch: () => Promise.reject(new Error("not used")),
    commandFetch: () => Promise.reject(new Error("Unexpected production fetch in typed-transport test")),
    eventSource: () => {
      throw new Error("Workflow SSE is not supported");
    },
    base: "/app/next/",
    pathname: () => "/app/next/workflows",
    push: () => undefined,
    onPopState: () => () => undefined,
    now: () => 0,
    setTitle: () => undefined,
    assign: () => undefined,
    open: () => false,
  };
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 14; index += 1) await Promise.resolve();
  });
}

function statusCall(payload: unknown, status = 200, code?: string): ExpectedCall {
  return { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}`, payload, status, code };
}

function resultCalls(): ExpectedCall[] {
  return [
    { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/manifest`, status: 404, code: "not_found" },
    { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/outputs`, payload: declaredOutputsBody() },
    { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/results`, payload: resultsBody() },
  ];
}

function approvedExecution() {
  const body = executionBody("running", "succeeded");
  (body.execution as Record<string, unknown>).gates = {
    review: { approved: true, approver: PRINCIPAL, comment: "human review" },
  };
  return body;
}

async function mountExecution(transport: WorkflowTransport, executionId = EXECUTION_ID) {
  const mounted = mount(
    <WorkflowWorkbenchPage env={env()} session={session()} executionId={executionId} transport={transport} />,
  );
  await settle();
  return mounted;
}

describe("WorkflowWorkbenchPage durable execution projection", () => {
  it("stops at waiting_approval, posts one approve decision/comment, polls again, and reads results", async () => {
    const decisionPath = `/gw/workflows/executions/${EXECUTION_ID}/steps/review/approve`;
    const transport = new FakeTransport([
      statusCall(executionBody("running", "waiting_approval")),
      {
        method: "POST",
        path: decisionPath,
        body: { approved: true, comment: "human review" },
        payload: approvedExecution(),
      },
      statusCall(executionBody("succeeded", "succeeded")),
      ...resultCalls(),
    ]);
    const { container } = await mountExecution(transport);

    expect(one(container, ".r4-workflow-execution-status").textContent).toContain("running");
    expect(one(container, ".r4-workflow-review-gate").textContent).toContain("Step review is waiting for your approval");
    expect(transport.calls).toHaveLength(1);
    typeInto(one(container, "#r4-workflow-gate-comment") as HTMLTextAreaElement, "human review");
    click(one(container, ".r4-workflow-approve"));
    await settle();
    await vi.waitFor(() => {
      expect(one(container, ".r4-workflow-results").textContent).toContain("chained");
    });

    expect(transport.calls[1]?.body).toEqual({ approved: true, comment: "human review" });
    expect(transport.calls[1]?.body).not.toHaveProperty("approver");
    expect(one(container, ".r4-workflow-execution-status").textContent).toContain("succeeded");
    expect(one(container, ".r4-workflow-results").textContent).toContain("chained");
    expect(one(container, ".r4-workflow-declared-outputs").textContent).toContain("produced.txt");
    expect(one(container, ".r4-workflow-declared-outputs").textContent).toContain("sha256: verified");
    expect(all(container, ".r4-workflow-downloads a")).toHaveLength(0);
    // UX review 2026-12-30, web-next-rubric-34: said in plain words, and with no
    // outputs link given to the page there is none.
    expect(container.textContent).toContain("These files can be checked and downloaded here only during the page visit that started the run.");
    expect(container.textContent).not.toMatch(/caller-owned|-output pair/);
    expect(all(container, ".r4-workflow-review-outputs")).toHaveLength(0);
    expect(container.textContent).not.toContain("do-not-turn-this-arbitrary-string-into-a-download");
    expect(transport.remaining).toBe(0);
  });

  // UX review 2026-12-30, web-next-rubric-34: a finished run leads to its outputs.
  it("a finished run links to its outputs with the run's id, opened without a reload", async () => {
    const transport = new FakeTransport([statusCall(executionBody("succeeded", "succeeded")), ...resultCalls()]);
    const opened: string[] = [];
    const outputsLink = (executionId: string) => ({
      href: `/app/next/media/run/${executionId}`,
      open: () => {
        opened.push(executionId);
      },
    });
    const { container } = mount(
      <WorkflowWorkbenchPage env={env()} session={session()} executionId={EXECUTION_ID} transport={transport} outputsLink={outputsLink} />,
    );
    await settle();
    await vi.waitFor(() => {
      expect(all(container, ".r4-workflow-review-outputs a")).toHaveLength(1);
    });
    const link = one(container, ".r4-workflow-review-outputs a") as HTMLAnchorElement;
    expect(link.textContent).toBe("Review the outputs of this run");
    expect(link.getAttribute("href")).toBe(`/app/next/media/run/${EXECUTION_ID}`);
    click(link);
    expect(opened).toEqual([EXECUTION_ID]);
    // A modified click (new tab) is left to the browser, on the real address.
    const modified = new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true });
    link.addEventListener("click", (event) => event.preventDefault(), { once: true });
    act(() => {
      link.dispatchEvent(modified);
    });
    expect(opened).toEqual([EXECUTION_ID]);
  });

  it("preserves a 409 double-decision refusal and does not resume polling", async () => {
    vi.useFakeTimers();
    const detail = `Step 'review' in execution '${EXECUTION_ID}' already has a recorded gate decision; do not replace it`;
    const decisionPath = `/gw/workflows/executions/${EXECUTION_ID}/steps/review/approve`;
    const transport = new FakeTransport([
      statusCall(executionBody("running", "waiting_approval")),
      {
        method: "POST",
        path: decisionPath,
        body: { approved: true, comment: "" },
        status: 409,
        code: "workflows.conflict",
        rawBody: JSON.stringify({ detail }),
      },
    ]);
    const { container } = await mountExecution(transport);
    click(one(container, ".r4-workflow-approve"));
    await settle();

    const alert = one(container, ".r4-workflow-execution [role='alert']");
    expect(alert.textContent).toContain("workflows.conflict");
    expect(alert.textContent).toContain("409");
    expect(alert.textContent).toContain(detail);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(transport.calls).toHaveLength(2);
    expect(transport.calls.filter((call) => call.path === decisionPath)).toHaveLength(1);
    expect(all(container, ".r4-workflow-approve")).toHaveLength(1);
  });

  it("does not resume polling after a recorded Reject decision", async () => {
    vi.useFakeTimers();
    const decisionPath = `/gw/workflows/executions/${EXECUTION_ID}/steps/review/approve`;
    const failedResults = resultsBody();
    failedResults.execution_status = "failed";
    const failedOutputs = declaredOutputsBody();
    failedOutputs.execution_status = "failed";
    const transport = new FakeTransport([
      statusCall(executionBody("running", "waiting_approval")),
      {
        method: "POST",
        path: decisionPath,
        body: { approved: false, comment: "stop this run" },
        payload: executionBody("failed", "rejected"),
      },
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/manifest`, status: 404, code: "not_found" },
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/outputs`, payload: failedOutputs },
      { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/results`, payload: failedResults },
    ]);
    const { container } = await mountExecution(transport);
    typeInto(one(container, "#r4-workflow-gate-comment") as HTMLTextAreaElement, "stop this run");
    click(one(container, ".r4-workflow-reject"));
    await settle();
    click(one(container, ".r4-workflow-reject-confirm"));
    await settle();

    expect(one(container, ".r4-workflow-execution-status").textContent).toContain("failed");
    expect(all(container, ".r4-workflow-review-gate form")).toHaveLength(0);
    expect(one(container, ".r4-workflow-review-gate").getAttribute("data-gate-state")).toBe("sent");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(transport.calls.filter((call) => call.path === `/gw/workflows/executions/${EXECUTION_ID}`)).toHaveLength(1);
    expect(transport.remaining).toBe(0);
  });

  it("stops polling on the first owner rejection without a browser retry state machine", async () => {
    vi.useFakeTimers();
    const detail = "Status read denied once; the browser must not retry in a background loop";
    const transport = new FakeTransport([
      statusCall({ detail }, 503, "workflows.status_unavailable"),
    ]);
    const { container } = await mountExecution(transport);

    expect(one(container, ".r4-workflow-execution [role='alert']").textContent).toContain(detail);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(transport.calls).toHaveLength(1);
    expect(all(container, ".r4-workflow-results")).toHaveLength(0);
    expect(all(container, "button")).not.toSatisfy((buttons) => buttons.some((button: HTMLElement) => /Retry|Reconnect|Cancel|Reproduce/.test(button.textContent ?? "")));
  });
});

class HangingStatusTransport implements WorkflowTransport {
  readonly calls: WorkflowTransportRequest[] = [];
  private resolveResponse: ((response: WorkflowTransportResponse) => void) | undefined;

  request(request: WorkflowTransportRequest): Promise<WorkflowTransportResponse> {
    expect(request.method).toBe("GET");
    // The list of workflows is read beside the run; it is answered, and is not one of the status calls.
    if (request.path === LIST_PATH) return Promise.resolve({ status: 200, body: JSON.stringify(workflowListBody()) });
    expect(request.path).toBe(`/gw/workflows/executions/${EXECUTION_ID}`);
    this.calls.push(request);
    return new Promise((resolve) => {
      this.resolveResponse = resolve;
    });
  }

  respond(): void {
    this.resolveResponse?.({ status: 200, body: JSON.stringify(executionBody("running", "waiting_approval")) });
  }
}

describe("WorkflowWorkbenchPage ephemeral binding lifecycle", () => {
  it("aborts pending polling across repeated user/project changes and ignores the old update", async () => {
    const transport = new HangingStatusTransport();
    const mounted = mount(
      <WorkflowWorkbenchPage env={env()} session={session()} executionId={EXECUTION_ID} transport={transport} />,
    );
    await settle();
    expect(transport.calls).toHaveLength(1);
    const firstSignal = transport.calls[0]?.signal;
    expect(firstSignal?.aborted).toBe(false);

    mounted.rerender(
      <WorkflowWorkbenchPage env={env()} session={session("other-user", "other-project")} transport={transport} />,
    );
    mounted.rerender(
      <WorkflowWorkbenchPage env={env()} session={session("third-user", "third-project")} transport={transport} />,
    );
    await settle();
    expect(firstSignal?.aborted).toBe(true);
    expect(transport.calls).toHaveLength(1);

    transport.respond();
    await settle();
    expect(mounted.container.textContent).not.toContain("waiting_approval");
    expect(mounted.container.textContent).not.toContain(EXECUTION_ID);
    mounted.unmount();
    expect(transport.calls).toHaveLength(1);
  });

  it("aborts the selected execution when the component unmounts", async () => {
    const transport = new HangingStatusTransport();
    const mounted = await mountExecution(transport);
    const signal = transport.calls[0]?.signal;
    mounted.unmount();
    await settle();
    expect(signal?.aborted).toBe(true);
    expect(transport.calls).toHaveLength(1);
  });
});
