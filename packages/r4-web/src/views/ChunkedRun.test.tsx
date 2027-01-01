// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { ChunkedRunState } from "../companion/workflowBatch";

interface TestElement {
  type: unknown;
  props: Record<string, any>;
}

let hookState: unknown[] = [];
let hookCursor = 0;

function useState<T>(initial: T) {
  const index = hookCursor++;
  hookState[index] ??= initial;
  return [hookState[index] as T, (next: T) => { hookState[index] = next; }] as const;
}

function useRef<T>(initial: T) {
  const index = hookCursor++;
  hookState[index] ??= { current: initial };
  return hookState[index] as { current: T };
}

const jsx = (type: unknown, props: Record<string, any>): TestElement => ({ type, props: props ?? {} });
mock.module("react", () => ({ useRef, useState }));
mock.module("react/jsx-runtime", () => ({ jsx, jsxs: jsx, Fragment: "fragment" }));
mock.module("react/jsx-dev-runtime", () => ({ jsxDEV: jsx, Fragment: "fragment" }));
const gatewayFetchMock = mock(async (_path: string, _init?: RequestInit) => new Response("{}"));
mock.module("../companion/gateway", () => ({ gatewayFetch: gatewayFetchMock }));

const { ChunkedRun, PlannedChunks } = await import("./ChunkedRun");

/** Every element of the tree, with function components expanded. */
function elements(value: any): TestElement[] {
  if (Array.isArray(value)) return value.flatMap(elements);
  if (typeof value !== "object" || value === null) return [];
  if (typeof value.type === "function") return elements(value.type(value.props));
  return [value, ...elements(value.props.children)];
}

function text(value: any): string {
  if (Array.isArray(value)) return value.map(text).join("");
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (typeof value !== "object" || value === null) return "";
  return typeof value.type === "function" ? text(value.type(value.props)) : text(value.props.children);
}

function run(status: string | null, chunkStatus: string): ChunkedRunState {
  const chunks = [0, 1].map((index) => (
    { index, execution_id: `wf-c${index}`, status: chunkStatus, items: 2 }
  ));
  return { execution_id: "wf-p", status, chunks };
}

const opened: string[] = [];

function render(started: ChunkedRunState = run(null, "submitted")) {
  hookCursor = 0;
  return ChunkedRun({ started, onOpenRun: (id) => opened.push(id) });
}

function refresh(): Promise<void> {
  return elements(render()).find((element) => element.type === "button")!.props.onClick();
}

beforeEach(() => {
  hookState = [];
  opened.length = 0;
  gatewayFetchMock.mockClear();
});

describe("chunked run", () => {
  test("opens the run of a chunk", () => {
    const links = elements(render()).filter((element) => element.type === "a");
    links[1].props.onClick();
    expect(opened).toEqual(["wf-c1"]);
  });

  test("refreshes the parent and its chunks", async () => {
    expect(text(render())).toContain("submitted");
    gatewayFetchMock.mockImplementation(async () => new Response(
      JSON.stringify({ status: "ok", execution: run("failed", "succeeded") }),
    ));
    await refresh();
    expect(text(render())).toContain("Parent run: wf-p (failed)");
    expect(text(render())).not.toContain("submitted");
  });

  test("keeps the last known chunks when a refresh fails", async () => {
    gatewayFetchMock.mockImplementation(async () => new Response("{}", { status: 503 }));
    await refresh();
    expect(text(render())).toContain("Request error: Workflow status request failed: 503");
    expect(text(render())).toContain("wf-c1");
  });

  test("cancels the whole selection", async () => {
    let accept!: () => void;
    const accepted = new Promise<void>((resolve) => { accept = resolve; });
    gatewayFetchMock.mockImplementation(async (_path: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        await accepted;
        return new Response("{}", { status: 200 });
      }
      return new Response(JSON.stringify({
        status: "ok",
        execution: run("cancelled", "cancelled"),
      }));
    });

    const initial = render(run("running", "running"));
    const cancel = elements(initial).find((element) => (
      element.type === "button" && text(element) === "Cancel whole selection"
    ));
    expect(cancel).toBeDefined();

    const first = cancel!.props.onClick() as Promise<void>;
    const duplicate = cancel!.props.onClick() as Promise<void>;
    expect(gatewayFetchMock.mock.calls).toEqual([
      ["/gw/workflows/executions/wf-p/cancel", { method: "POST" }],
    ]);

    const pending = render();
    const pendingCancel = elements(pending).find((element) => (
      element.type === "button" && text(element).includes("Cancelling whole selection")
    ));
    expect(pendingCancel?.props.disabled).toBe(true);
    expect(text(pending)).toContain("Parent run: wf-p (running)");
    expect(text(pending)).not.toContain("Parent run: wf-p (cancelled)");

    accept();
    await Promise.all([first, duplicate]);
    const refreshed = render();
    expect(text(refreshed)).toContain("Parent run: wf-p (cancelled)");
    expect(text(refreshed)).toContain("wf-c1");
    expect(text(refreshed)).not.toContain("Cancel whole selection");
    expect(gatewayFetchMock.mock.calls).toHaveLength(2);
    expect(gatewayFetchMock.mock.calls[1][0]).toBe("/gw/workflows/executions/wf-p");
    expect(gatewayFetchMock.mock.calls.filter(([, init]: [string, RequestInit?]) => (
      init?.method === "POST"
    ))).toHaveLength(1);
  });

  test("keeps the current selection when cancellation fails", async () => {
    gatewayFetchMock.mockImplementation(async () => new Response("{}", {
      status: 409,
      statusText: "Conflict",
    }));
    const initial = render(run("running", "running"));
    const cancel = elements(initial).find((element) => (
      element.type === "button" && text(element) === "Cancel whole selection"
    ));
    expect(cancel).toBeDefined();
    await cancel!.props.onClick();

    const failed = render();
    expect(text(failed)).toContain(
      "Request error: Workflow cancellation request failed: 409 Conflict",
    );
    expect(text(failed)).toContain("Parent run: wf-p (running)");
    expect(text(failed)).toContain("wf-c1");
    expect(gatewayFetchMock.mock.calls).toHaveLength(1);
  });

  test.each(["succeeded", "failed", "cancelled", "completed"])(
    "does not offer cancellation for a %s parent",
    (status: string) => {
      const terminal = render(run(status, status));
      expect(elements(terminal).some((element) => (
        element.type === "button" && text(element).includes("Cancel whole selection")
      ))).toBe(false);
    },
  );

  test("bounds a large chunk table and reveals rows on demand", () => {
    const chunks = Array.from({ length: 55 }, (_, index) => ({
      index,
      execution_id: `wf-c${index}`,
      status: "running",
      items: 1,
    }));
    const started = { execution_id: "wf-p", status: "running", chunks };
    const initial = render(started);
    const initialLinks = elements(initial).filter((element) => element.type === "a");

    expect(initialLinks).toHaveLength(50);
    expect(text(initialLinks[0])).toBe("wf-c0");
    expect(text(initialLinks[49])).toBe("wf-c49");
    expect(text(initial)).toContain("5 hidden");
    expect(text(initial)).not.toContain("wf-c50");

    const reveal = elements(initial).find((element) => (
      element.type === "button" && text(element).includes("Show")
    ));
    expect(reveal).toBeDefined();
    reveal!.props.onClick();

    const revealed = render(started);
    const revealedLinks = elements(revealed).filter((element) => element.type === "a");
    expect(revealedLinks.map(text)).toEqual(chunks.map((chunk) => chunk.execution_id));
    expect(text(revealed)).not.toContain("hidden");
    revealedLinks[50].props.onClick();
    expect(opened).toEqual(["wf-c50"]);
  });
});

test("a plan's split is cut after five sizes and absent for one run", () => {
  const plan = { input_manifest: { chunks: Array(40).fill(200) } };
  expect(text(PlannedChunks({ plan }))).toBe(
    "This plan starts 40 runs for 8000 objects (200, 200, 200, 200, 200, …).",
  );
  expect(PlannedChunks({ plan: { input_manifest: { items: [] } } })).toBeNull();
});
