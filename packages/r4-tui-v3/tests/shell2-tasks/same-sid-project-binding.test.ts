/** Same-session project switches bind every inventory page and cached Task. */

import { describe, expect, it } from "bun:test";

import { taskIds } from "../../../r4-console-core/src/tasks/index";
import { PagesController } from "../../src/shell2/pages/controller";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { FakeBridge, initResult, settle, type Rec } from "../shell2/helpers";

const SID = "same-session";
const ALPHA = "project-alpha";
const BETA = "project-beta";

type Route = (params: Rec) => unknown | Promise<unknown>;

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

class ProjectBindingBridge extends FakeBridge {
  readonly calls: Array<{ method: string; params: Rec }> = [];
  readonly routes = new Map<string, Route>();
  project = ALPHA;
  switchError: string | null = null;
  reloadError: string | null = null;

  override request(method: string, params: Rec = {}): Promise<unknown> {
    this.calls.push({ method, params });
    const route = this.routes.get(method);
    if (!route) return super.request(method, params);
    try {
      return Promise.resolve(route(params));
    } catch (error) {
      return Promise.reject(error);
    }
  }
}

function snapshot(project: string): Rec {
  return initResult({ id: SID }, { project_id: project });
}

function workflow(id: string, status = "running"): Rec {
  return {
    execution_id: id,
    user_id: "owner",
    durable_job_id: `job-${id}`,
    status,
    steps: [{ name: `${id}-step`, status }],
  };
}

function job(id: string, project: string, status = "running"): Rec {
  return {
    job_id: id,
    project_id: project,
    user_id: "owner",
    job_type: "workflow_execution",
    status,
  };
}

function workflowPage(rows: Rec[], next: string | null = null): Rec {
  return { status: "ok", count: rows.length, executions: rows, next_cursor: next };
}

function jobPage(rows: Rec[], next: string | null = null): Rec {
  return { jobs: rows, total: rows.length, limit: 50, offset: 0, next_cursor: next };
}

function queued(replies: readonly unknown[]): Route {
  let index = 0;
  return () => replies[Math.min(index++, replies.length - 1)];
}

function inventory(bridge: ProjectBindingBridge, workflows: readonly unknown[], jobs: readonly unknown[]): void {
  bridge.routes.set("workflow.executions.list", queued(workflows));
  bridge.routes.set("jobs.durable.list", queued(jobs));
}

interface Rig {
  bridge: ProjectBindingBridge;
  runtime: SessionRuntime;
  pages: PagesController;
  toasts: string[];
}

async function rig(): Promise<Rig> {
  const bridge = new ProjectBindingBridge();
  bridge.initResult = snapshot(ALPHA);
  bridge.routes.set("teamup.list", () => ({ sessions: [] }));
  bridge.routes.set("loops.list", () => ({ loops: [] }));
  // The poll reads TeamService plan runs last (G8, 2026-12-04).
  bridge.routes.set("team.runs", () => ({ runs: [], count: 0 }));
  bridge.routes.set("workflow.detail", (params) => ({
    execution: { execution_id: params.execution_id, durable_job_id: `job-${params.execution_id}`, status: "running" },
  }));
  bridge.routes.set("get_job", (params) => ({
    job: { job_id: params.job_id, project_id: bridge.project, user_id: "owner", status: "running" },
  }));
  bridge.routes.set("project_list", () => ({
    projects: [{ project_id: ALPHA }, { project_id: BETA }],
    current: bridge.project,
  }));
  bridge.routes.set("project_switch", (params) => {
    if (bridge.switchError) throw new Error(bridge.switchError);
    bridge.project = String(params.project_id);
    return { ok: true, project_id: bridge.project, selected: true, config_changed: true };
  });
  bridge.routes.set("load_session", () => {
    if (bridge.reloadError) throw new Error(bridge.reloadError);
    return snapshot(bridge.project);
  });
  const runtime = new SessionRuntime({ bridge, now: () => 1_700_000_000_000 });
  const toasts: string[] = [];
  const pages = new PagesController({
    host: {
      request: (method, params, timeout) => runtime.request(method, params, timeout),
      view: () => runtime.view(),
      bridge: () => runtime.status,
      exceptions: () => runtime.exceptions(),
    },
    now: () => 1_700_000_000_000,
    onChange: () => undefined,
    toast: (text) => toasts.push(text),
  });
  await runtime.start();
  return { bridge, runtime, pages, toasts };
}

async function chooseBeta(rig: Rig): Promise<void> {
  void rig.pages.open("projects");
  await settle();
  rig.pages.key("down");
  rig.pages.key("enter");
  await settle();
  await settle();
}

async function seedAlpha(rig: Rig): Promise<void> {
  inventory(rig.bridge, [workflowPage([workflow("ex-alpha")])], [jobPage([job("job-ex-alpha", ALPHA)])]);
  await rig.runtime.pollTasks();
  expect(rig.runtime.view().session.project).toBe(ALPHA);
  expect(rig.runtime.view().tasks.byId[taskIds.workflow("ex-alpha")]?.state).toBe("running");
  expect(rig.runtime.view().tasks.byId[taskIds.job("job-ex-alpha")]?.state).toBe("running");
}

function callsOf(rig: Rig, method: string): Array<{ method: string; params: Rec }> {
  return rig.bridge.calls.filter((call) => call.method === method);
}

describe("same-SID project binding", () => {
  it("the production switch/reload path discards a late continuation and accepts fresh B cursor pages", async () => {
    const r = await rig();
    await seedAlpha(r);
    const late = deferred<Rec>();
    inventory(r.bridge, [workflowPage([workflow("ex-a-first")], "a-continue"), late.promise], [jobPage([])]);
    const polling = r.runtime.pollTasks();
    await settle();

    await chooseBeta(r);
    expect(r.runtime.view().session.project).toBe(BETA);
    expect(callsOf(r, "load_session").map((call) => call.params)).toEqual([{ session_id: SID }]);
    expect(r.runtime.view().tasks.order).toEqual([]);

    late.resolve(workflowPage([workflow("ex-a-late")]));
    expect(await polling).toBe(0);
    expect(r.runtime.view().tasks.byId[taskIds.workflow("ex-a-late")]).toBeUndefined();
    expect(r.runtime.view().tasks.byId[taskIds.job("job-ex-a-late")]).toBeUndefined();

    inventory(
      r.bridge,
      [workflowPage([workflow("ex-b-first")], "b-continue"), workflowPage([workflow("ex-b-second", "succeeded")])],
      [jobPage([job("job-ex-b-first", BETA)], "b-jobs-continue"), jobPage([job("job-ex-b-second", BETA, "completed")])],
    );
    await r.runtime.pollTasks();

    const tasks = r.runtime.view().tasks.byId;
    expect(tasks[taskIds.workflow("ex-b-first")]?.state).toBe("running");
    expect(tasks[taskIds.workflow("ex-b-second")]?.state).toBe("done");
    expect(tasks[taskIds.job("job-ex-b-first")]?.state).toBe("running");
    expect(tasks[taskIds.job("job-ex-b-second")]?.state).toBe("done");
    expect(tasks[taskIds.job("job-ex-alpha")]).toBeUndefined();
    expect(callsOf(r, "workflow.executions.list").slice(-2).map((call) => call.params)).toEqual([
      { limit: 50 },
      { limit: 50, cursor: "b-continue" },
    ]);
    expect(callsOf(r, "jobs.durable.list").slice(-2).map((call) => call.params)).toEqual([
      { limit: 50 },
      { limit: 50, cursor: "b-jobs-continue" },
    ]);
  });

  it("a late first A page is ignored before its cursor is followed", async () => {
    const r = await rig();
    await seedAlpha(r);
    const late = deferred<Rec>();
    inventory(r.bridge, [late.promise, workflowPage([workflow("ex-a-continuation")])], [jobPage([])]);
    const before = callsOf(r, "workflow.executions.list").length;
    const polling = r.runtime.pollTasks();
    await settle();
    expect(callsOf(r, "workflow.executions.list")).toHaveLength(before + 1);

    await chooseBeta(r);
    late.resolve(workflowPage([workflow("ex-a-late-first")], "a-continue"));
    expect(await polling).toBe(0);
    expect(callsOf(r, "workflow.executions.list")).toHaveLength(before + 1);
    expect(r.runtime.view().tasks.byId[taskIds.workflow("ex-a-late-first")]).toBeUndefined();

    inventory(r.bridge, [workflowPage([workflow("ex-b")])], [jobPage([job("job-ex-b", BETA)])]);
    await r.runtime.pollTasks();
    expect(r.runtime.view().tasks.byId[taskIds.workflow("ex-b")]?.state).toBe("running");
    expect(r.runtime.view().tasks.byId[taskIds.job("job-ex-b")]?.state).toBe("running");
  });

  it("switch denial preserves A; reload failure freezes inventory without clearing A", async () => {
    const r = await rig();
    await seedAlpha(r);
    r.bridge.switchError = "owner refused switch (403)";
    await chooseBeta(r);
    expect(callsOf(r, "load_session")).toHaveLength(0);
    expect(r.runtime.view().session.project).toBe(ALPHA);
    expect(r.runtime.view().tasks.byId[taskIds.job("job-ex-alpha")]?.state).toBe("running");

    r.bridge.switchError = null;
    r.bridge.reloadError = "canonical reload unavailable";
    await chooseBeta(r);
    expect(r.toasts.at(-1)).toContain("inventory polling is paused");
    expect(r.runtime.view().session.project).toBe(ALPHA);
    expect(r.runtime.view().tasks.byId[taskIds.job("job-ex-alpha")]?.state).toBe("running");
    const workflowCalls = callsOf(r, "workflow.executions.list").length;
    const jobCalls = callsOf(r, "jobs.durable.list").length;
    expect(await r.runtime.pollTasks()).toBe(0);
    expect(callsOf(r, "workflow.executions.list")).toHaveLength(workflowCalls);
    expect(callsOf(r, "jobs.durable.list")).toHaveLength(jobCalls);
    expect(r.runtime.view().tasks.byId[taskIds.workflow("ex-alpha")]?.state).toBe("running");
    expect(r.runtime.view().tasks.byId[taskIds.job("job-ex-alpha")]?.state).toBe("running");
  });
});
