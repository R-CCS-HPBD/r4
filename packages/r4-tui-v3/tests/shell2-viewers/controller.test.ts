/**
 * Lane UX-S6b review (2026-11-27): the mount (`controller.ts`) with lane
 * UX-S4's real side controller. Each test fails on the code before the
 * review:
 * - a Tasks verb that opens a viewer left the list holding the keys, so the
 *   viewer was not drawn until a second Esc;
 * - a followed log polled every 3 s even while the last read was still on
 *   its way, and the newer read dropped the older reply: a bridge slower
 *   than the poll never showed a line;
 * - a viewer stayed open, with the old session's content, after the
 *   runtime moved to another session.
 */

import { describe, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { sessionView } from "../../../r4-console-core/src/view/index";
import { type SideRuntime, createSideController } from "../../src/shell2/tasks/controller";
import { createViewerController } from "../../src/shell2/viewers/controller";
import { VIEWER_KEYS } from "../../src/shell2/viewers/frame";
import { NO_EXECUTIONS_MESSAGE } from "../../src/shell2/viewers/run-pick";
import { NOW, runsState } from "../shell2-tasks/fixtures";

interface Call {
  method: string;
  resolve(value: unknown): void;
}

function mount(width = 120) {
  return createRoot((dispose) => {
    const [version, setVersion] = createSignal(0);
    const calls: Call[] = [];
    const runtime: SideRuntime & { sessionId: string } = {
      sessionId: "s1",
      view: () => sessionView(runsState(), "s1")!,
      viewState: () => runsState(),
      request: (method) => new Promise((resolve) => calls.push({ method, resolve })),
      answerApproval: () => undefined,
      answerQuestion: () => undefined,
      inspectAgent: () => false,
    };
    const base = { runtime, toast: () => undefined, width: () => width, height: () => 30, version, spinnerFrame: () => 0 };
    const viewers = createViewerController(base);
    const sides = viewers.wrap(
      createSideController({ ...base, copy: () => undefined, now: () => NOW, openView: viewers.openTask }),
    );
    const bump = (): void => void setVersion((n) => n + 1);
    return { viewers, sides, runtime, calls, bump, dispose };
  });
}

type App = ReturnType<typeof mount>;

/** Move the list's cursor onto `taskId` (at most 20 rows down). */
function cursorTo(app: App, taskId: string): void {
  for (let i = 0; i < 20 && !(app.sides.side().list.cursor ?? "").endsWith(taskId); i += 1) app.sides.key("down");
  expect(app.sides.side().list.cursor ?? "").toEndWith(taskId);
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("the viewer controller in the side region", () => {
  test("open DAG from the Tasks menu: the viewer has the keys and is drawn", () => {
    const app = mount();
    app.sides.globalKey("ctrl+t");
    cursorTo(app, "workflow:old");
    app.sides.key(".");
    const dag = app.sides.side().menu?.items.find((item) => item.id === "dag");
    expect(dag).toBeDefined();
    app.sides.key(dag!.key);
    expect(app.viewers.state()?.target).toMatchObject({ kind: "dag", executionId: "old" });
    expect(app.sides.side().open).toBe(false);
    expect(app.sides.ui().keys).toEqual(VIEWER_KEYS);
    expect(app.sides.frame().panel.some((row) => row.spans.some((s) => s.text.includes("▤ old")))).toBe(true);
    app.dispose();
  });

  test("a followed log does not poll again while its read is on the way", async () => {
    const app = mount();
    app.viewers.open({ kind: "log", sid: "s1", title: "job 77", jobId: "77" });
    app.calls[0]!.resolve({ log: "one" });
    await settle();
    app.sides.tick(3);
    expect(app.calls).toHaveLength(2);
    app.sides.tick(6);
    app.sides.tick(9);
    expect(app.calls).toHaveLength(2);
    app.calls[1]!.resolve({ log: "one\ntwo" });
    await settle();
    expect(app.viewers.state()?.load).toEqual({ phase: "ready", content: { kind: "text", text: "one\ntwo" } });
    app.sides.tick(12);
    expect(app.calls).toHaveLength(3);
    app.dispose();
  });

  test("the session on screen changes: the viewer of the old one closes", () => {
    const app = mount();
    app.viewers.openRun("new");
    expect(app.viewers.state()).not.toBeNull();
    app.bump();
    expect(app.viewers.state()).not.toBeNull();
    app.runtime.sessionId = "s2";
    app.bump();
    expect(app.viewers.state()).toBeNull();
    expect(app.sides.hasKeys()).toBe(false);
    app.dispose();
  });

  test("a viewer opened before the first snapshot survives it", () => {
    const app = mount();
    app.runtime.sessionId = "";
    app.viewers.openRun("new");
    app.runtime.sessionId = "s1";
    app.bump();
    expect(app.viewers.state()).not.toBeNull();
    app.runtime.sessionId = "s2";
    app.bump();
    expect(app.viewers.state()).toBeNull();
    app.dispose();
  });
});

/** A viewer controller over a bridge that answers each method from `replies`
 * (called with the call count) and records every call and toast. */
function answering(replies: Record<string, (n: number) => unknown>) {
  return createRoot((dispose) => {
    const [version] = createSignal(0);
    const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const toasts: string[] = [];
    const counts = new Map<string, number>();
    const runtime: SideRuntime & { sessionId: string } = {
      sessionId: "s1",
      view: () => sessionView(runsState(), "s1")!,
      viewState: () => runsState(),
      request: (method: string, params?: Record<string, unknown>) => {
        calls.push({ method, params });
        const n = (counts.get(method) ?? 0) + 1;
        counts.set(method, n);
        const reply = replies[method];
        return reply ? Promise.resolve(reply(n)) : Promise.reject(new Error(`no ${method}`));
      },
      answerApproval: () => undefined,
      answerQuestion: () => undefined,
      inspectAgent: () => false,
    };
    const host = { runtime, toast: (text: string) => void toasts.push(text), width: () => 120, height: () => 30, version, spinnerFrame: () => 0 };
    const viewers = createViewerController(host);
    const sides = viewers.wrap(createSideController({ ...host, copy: () => undefined, now: () => NOW, openView: viewers.openTask }));
    return { viewers, sides, calls, toasts, dispose };
  });
}

const execution = (status: string) => ({
  execution: { execution_id: "new", workflow_name: "fx", status, results: { steps: { fetch: { status } } } },
});

describe("following a run and picking it (shell2 parity D2, D3, D4; 2026-12-04)", () => {
  test("a running graph is read again every poll and stops once the run ended", async () => {
    const app = answering({ "workflow.detail": (n) => execution(n < 2 ? "running" : "completed"), "workflow.package": () => ({}) });
    app.viewers.openRun("new");
    await settle();
    const reads = (): number => app.calls.filter((call) => call.method === "workflow.detail").length;
    expect(reads()).toBe(1);
    app.sides.tick(3);
    await settle();
    expect(reads()).toBe(2);
    app.sides.tick(6);
    await settle();
    expect(reads()).toBe(2);
    app.dispose();
  });

  test("completed run with live keep:window row is re-read; stops when it stops (ADR-123 slice 5e)", async () => {
    const row = (status: string) => ({ key: "e1", model: "m", origin: "started", visibility: "full", status, keep: "window", steps: ["fetch"] });
    const serving = (status: string) => ({ v: 1, run_terminal: true, endpoints: [row(status)], steps: { fetch: { endpoint: "e1", phase: "routed" } } });
    const detail = (n: number) => ({ execution: { ...execution("completed").execution, serving: serving(n < 3 ? "ready" : "expired") } });
    const app = answering({ "workflow.detail": detail, "workflow.package": () => ({}) });
    app.viewers.openRun("new");
    await settle();
    const reads = (): number => app.calls.filter((call) => call.method === "workflow.detail").length;
    for (const [tick, expected] of [[3, 2], [6, 3], [9, 3]] as const) {
      app.sides.tick(tick);
      await settle();
      expect(reads()).toBe(expected);
    }
    app.dispose();
  });

  test("release pending keeps one more read", async () => {
    const pending = { v: 1, run_terminal: true, endpoints: [{ key: "e1", model: "m", origin: "started", visibility: "full", status: "ready", keep: "run", release: "pending", steps: [] }], steps: {} };
    const released = { ...pending, endpoints: [{ ...pending.endpoints[0], status: "terminated", release: undefined }] };
    const detail = (n: number) => ({ execution: { ...execution("completed").execution, serving: n < 2 ? pending : released } });
    const app = answering({ "workflow.detail": detail, "workflow.package": () => ({}) });
    app.viewers.openRun("new");
    await settle();
    const reads = (): number => app.calls.filter((call) => call.method === "workflow.detail").length;
    app.sides.tick(3);
    await settle();
    expect(reads()).toBe(2);
    app.sides.tick(6);
    await settle();
    expect(reads()).toBe(2);
    app.dispose();
  });

  test("a planned keep:window row holds no endpoint: the ended run is not read again (review 2026-12-05)", async () => {
    const planned = { key: "e1", model: "m", origin: "planned", visibility: "full", keep: "window", keep_source: "policy", steps: ["late"] };
    const serving = { v: 1, run_terminal: true, endpoints: [planned], steps: { late: { endpoint: "e1", phase: "planned" } } };
    const app = answering({ "workflow.detail": () => ({ execution: { ...execution("failed").execution, serving } }), "workflow.package": () => ({}) });
    app.viewers.openRun("new");
    await settle();
    const reads = (): number => app.calls.filter((call) => call.method === "workflow.detail").length;
    app.sides.tick(3);
    await settle();
    expect(reads()).toBe(1);
    app.dispose();
  });

  test("a releasing row keeps the ended run read until it reports stopped (review 2026-12-05)", async () => {
    const row = (status: string, release?: string) => ({ key: "e1", model: "m", origin: "started", visibility: "full", status, keep: "run", release, steps: [] });
    const serving = (n: number) => ({ v: 1, run_terminal: true, endpoints: [n < 3 ? row("ready", "releasing") : row("terminated")], steps: {} });
    const detail = (n: number) => ({ execution: { ...execution("completed").execution, serving: serving(n) } });
    const app = answering({ "workflow.detail": detail, "workflow.package": () => ({}) });
    app.viewers.openRun("new");
    await settle();
    const reads = (): number => app.calls.filter((call) => call.method === "workflow.detail").length;
    for (const [tick, expected] of [[3, 2], [6, 3], [9, 3]] as const) {
      app.sides.tick(tick);
      await settle();
      expect(reads()).toBe(expected);
    }
    app.dispose();
  });

  test("no id opens the newest live run; a unique prefix opens its run", () => {
    const app = answering({});
    app.viewers.openRun("");
    expect(app.viewers.state()?.target).toMatchObject({ kind: "dag", executionId: "new" });
    app.viewers.openRun("ol");
    expect(app.viewers.state()?.target).toMatchObject({ kind: "dag", executionId: "old" });
    app.dispose();
  });

  test("the hint when no run is tracked is the classic one, word for word", async () => {
    const classic = await Bun.file(new URL("../../src/commands/workflow-graph.ts", import.meta.url)).text();
    expect(classic).toContain(JSON.stringify(NO_EXECUTIONS_MESSAGE));
  });

  test("a durable job reads its record then its traces", async () => {
    const app = answering({
      get_job: () => ({ job: { job_id: "77", status: "running", attempts: [{ attempt_no: 1, status: "running", backend: "slurm" }] } }),
      "traces.job": () => ({ traces: [{ step_name: "train", status: "ok", duration_ms: 4000 }] }),
    });
    app.viewers.open({ kind: "job", sid: "s1", title: "job 77", jobId: "77" });
    await settle();
    await settle();
    expect(app.calls.map((call) => call.method)).toEqual(["get_job", "traces.job"]);
    expect(app.viewers.state()?.load).toMatchObject({
      phase: "ready",
      content: { kind: "job", job: { jobId: "77", status: "running", traces: ["train · ok 4s"] } },
    });
    app.dispose();
  });
});
