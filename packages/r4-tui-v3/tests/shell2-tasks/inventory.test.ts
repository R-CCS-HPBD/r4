/** Real bridge inventory discovery: pagination is one bounded, atomic read. */

import { describe, expect, it } from "bun:test";

import { taskIds } from "../../../r4-console-core/src/tasks/index";
import { BridgeRequestError } from "../../src/bridge/wire";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { FakeBridge, initResult, settle, type Rec } from "../shell2/helpers";

type Route = (params: Rec) => unknown | Promise<unknown>;
interface Call {
  method: string;
  params: Rec;
}

class InventoryBridge extends FakeBridge {
  readonly calls: Call[] = [];
  readonly routes = new Map<string, Route>();

  override request(method: string, params: Rec = {}): Promise<unknown> {
    this.calls.push({ method, params });
    const route = this.routes.get(method);
    if (!route) return super.request(method, params);
    try {
      return Promise.resolve(route(params));
    } catch (err) {
      return Promise.reject(err);
    }
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function run(id: string, jobId: string, status = "running"): Rec {
  return {
    execution_id: id,
    workflow_name: `workflow-${id}`,
    project_id: "example",
    durable_job_id: jobId,
    status,
    steps: [{ name: `${id}-listed-step`, status: status === "running" ? "running" : "completed" }],
  };
}

function job(id: string, status = "running", type = "workflow_execution"): Rec {
  return {
    job_id: id,
    project_id: "example",
    job_type: type,
    status,
    created_at: "2026-11-29T00:00:00Z",
    updated_at: "2026-11-29T00:00:00Z",
    spec: { retained: true },
    attempts: [{ attempt_id: `${id}-attempt`, status }],
  };
}

function workflowPage(executions: Rec[], nextCursor: string | null = null, count = executions.length): Rec {
  return { status: "ok", count, executions, next_cursor: nextCursor };
}

function jobPage(jobs: Rec[], nextCursor: string | null = null, total = jobs.length): Rec {
  return { jobs, total, limit: 50, offset: 0, next_cursor: nextCursor };
}

const DEFAULT_ROUTES: Readonly<Record<string, Route>> = {
  "teamup.list": () => ({ sessions: [] }),
  "loops.list": () => ({ loops: [] }),
  "jobs.durable.list": () => jobPage([]),
  // 2026-12-04 (G8): the poll also lists TeamService plan runs.
  "team.runs": () => ({ runs: [], count: 0 }),
  "workflow.detail": (params) => ({
    execution: {
      execution_id: params.execution_id,
      workflow_name: "actual-detail",
      status: "running",
      steps: [{ name: "actual-detail-step", status: "running" }],
    },
  }),
  "get_job": (params) => ({ job: { job_id: params.job_id, status: "running", job_type: "workflow_execution" } }),
};

async function makeRuntime(routes: Readonly<Record<string, Route>> = {}) {
  const bridge = new InventoryBridge();
  bridge.initResult = initResult({ id: "session-a" }, { project_id: "example" });
  for (const [method, route] of Object.entries({ ...DEFAULT_ROUTES, ...routes })) bridge.routes.set(method, route);
  const runtime = new SessionRuntime({ bridge, now: () => 1_700_000_000_000 });
  await runtime.start();
  return { bridge, runtime };
}

function callsOf(bridge: InventoryBridge, method: string): Call[] {
  return bridge.calls.filter((call) => call.method === method);
}

async function seededRuntime() {
  const made = await makeRuntime({
    "workflow.executions.list": () => workflowPage([run("ex-live", "job-live")]),
    "jobs.durable.list": () => jobPage([job("job-live")]),
  });
  await made.runtime.pollTasks();
  expect(made.runtime.view().tasks.byId[taskIds.workflow("ex-live")]?.state).toBe("running");
  expect(made.runtime.view().tasks.byId[taskIds.job("job-live")]?.state).toBe("running");
  return made;
}

describe("shell2 real owner inventory pagination", () => {
  it("shows complete multi-page work only after both pages, then reads the actual live details", async () => {
    const secondWorkflow = deferred<Rec>();
    const { bridge, runtime } = await makeRuntime({
      "workflow.executions.list": (params) => params.cursor === undefined
        ? workflowPage([run("ex-1", "job-1")], "workflow-page-2")
        : secondWorkflow.promise,
      "jobs.durable.list": (params) => params.cursor === undefined
        ? jobPage([job("job-1")], "job-page-2")
        : jobPage([job("job-2", "completed"), job("job-3", "running", "knowledge_embed")]),
    });

    const polling = runtime.pollTasks();
    await settle();
    expect(callsOf(bridge, "workflow.executions.list")).toHaveLength(2);
    expect(runtime.view().tasks.order).toEqual([]);

    secondWorkflow.resolve(workflowPage([run("ex-2", "job-2", "completed")]));
    expect(await polling).toBeGreaterThan(0);
    expect(callsOf(bridge, "workflow.executions.list").map((call) => call.params)).toEqual([
      { limit: 50 },
      { limit: 50, cursor: "workflow-page-2" },
    ]);
    expect(callsOf(bridge, "jobs.durable.list").map((call) => call.params)).toEqual([
      { limit: 50 },
      { limit: 50, cursor: "job-page-2" },
    ]);
    expect(callsOf(bridge, "workflow.detail").map((call) => call.params)).toEqual([{ execution_id: "ex-1" }]);
    expect(callsOf(bridge, "get_job").map((call) => call.params)).toEqual([{ job_id: "job-1" }, { job_id: "job-3" }]);

    const tasks = runtime.view().tasks.byId;
    expect(tasks[taskIds.workflow("ex-1")]?.state).toBe("running");
    expect(tasks[taskIds.workflow("ex-2")]?.state).toBe("done");
    expect(tasks[taskIds.step("ex-2", "ex-2-listed-step")]).toBeDefined();
    expect(tasks[taskIds.job("job-1")]?.parentId).toBe(taskIds.workflow("ex-1"));
    expect(tasks[taskIds.job("job-2")]?.parentId).toBe(taskIds.workflow("ex-2"));
    expect(tasks[taskIds.job("job-3")]?.parentId).toBeUndefined();
    expect(await runtime.pollTasks()).toBe(0);
    expect(runtime.view().tasks.byId[taskIds.workflow("ex-2")]?.state).toBe("done");
  });

  it("retires disappeared work only when the terminal complete inventories arrive", async () => {
    const { bridge, runtime } = await seededRuntime();
    const terminal = deferred<Rec>();
    bridge.routes.set("workflow.executions.list", (params) => params.cursor === undefined
      ? workflowPage([], "finish-disappearance")
      : terminal.promise);
    bridge.routes.set("jobs.durable.list", () => jobPage([]));
    const workflowCalls = callsOf(bridge, "workflow.executions.list").length;
    const jobCalls = callsOf(bridge, "jobs.durable.list").length;

    const polling = runtime.pollTasks();
    await settle();
    expect(callsOf(bridge, "workflow.executions.list")).toHaveLength(workflowCalls + 2);
    expect(callsOf(bridge, "jobs.durable.list")).toHaveLength(jobCalls);
    expect(runtime.view().tasks.byId[taskIds.workflow("ex-live")]?.state).toBe("running");
    expect(runtime.view().tasks.byId[taskIds.job("job-live")]?.state).toBe("running");

    terminal.resolve(workflowPage([]));
    expect(await polling).toBeGreaterThan(0);
    expect(runtime.view().tasks.byId[taskIds.workflow("ex-live")]?.state).toBe("stopped");
    expect(runtime.view().tasks.byId[taskIds.job("job-live")]?.state).toBe("stopped");
  });

  it("an unsupported old bridge is a bounded empty inventory, never fabricated running work", async () => {
    const denied = (): never => {
      throw new BridgeRequestError("owner inventory denied (403)", undefined, "APIError");
    };
    const { bridge, runtime } = await makeRuntime({
      "workflow.executions.list": denied,
      "jobs.durable.list": denied,
    });
    expect(await runtime.pollTasks()).toBe(0);
    expect(runtime.view().tasks.order).toEqual([]);
    expect(callsOf(bridge, "workflow.executions.list")).toHaveLength(1);
    expect(callsOf(bridge, "jobs.durable.list")).toHaveLength(1);
  });

  it("repeated cursors stop after the repeated page without erasing the last complete work", async () => {
    const { bridge, runtime } = await seededRuntime();
    bridge.routes.set("workflow.executions.list", () => workflowPage([], "same-cursor"));
    const before = callsOf(bridge, "workflow.executions.list").length;

    expect(await runtime.pollTasks()).toBe(0);
    expect(callsOf(bridge, "workflow.executions.list")).toHaveLength(before + 2);
    expect(runtime.view().tasks.byId[taskIds.workflow("ex-live")]?.state).toBe("running");
    expect(runtime.view().tasks.byId[taskIds.job("job-live")]?.state).toBe("running");
  });

  it("malformed counts, rows, owner projects and oversized cursors are not empty-success authority", async () => {
    const invalidPages = [
      workflowPage([], null, 1),
      workflowPage([{}]),
      workflowPage([{ ...run("ex-other", "job-other"), project_id: "another-project" }]),
      workflowPage([], "x".repeat(513)),
    ];
    for (const invalid of invalidPages) {
      const { bridge, runtime } = await seededRuntime();
      bridge.routes.set("workflow.executions.list", () => invalid);
      const before = callsOf(bridge, "workflow.executions.list").length;
      expect(await runtime.pollTasks()).toBe(0);
      expect(callsOf(bridge, "workflow.executions.list")).toHaveLength(before + 1);
      expect(runtime.view().tasks.byId[taskIds.workflow("ex-live")]?.state).toBe("running");
      expect(runtime.view().tasks.byId[taskIds.workflow("ex-other")]).toBeUndefined();
    }
  });

  it("typed list failures preserve both earlier working folds and their attached job", async () => {
    const { bridge, runtime } = await seededRuntime();
    const denied = (): never => {
      throw new BridgeRequestError("denied", undefined, "APIError");
    };
    bridge.routes.set("workflow.executions.list", denied);
    bridge.routes.set("jobs.durable.list", denied);

    expect(await runtime.pollTasks()).toBe(0);
    expect(runtime.view().tasks.byId[taskIds.workflow("ex-live")]?.state).toBe("running");
    expect(runtime.view().tasks.byId[taskIds.job("job-live")]).toMatchObject({
      state: "running",
      parentId: taskIds.workflow("ex-live"),
    });
  });

  it("a late second A page is ignored wholly and B restarts without A's cursor or rows", async () => {
    const secondA = deferred<Rec>();
    let inB = false;
    const { bridge, runtime } = await makeRuntime({
      "workflow.executions.list": (params) => {
        if (inB) return workflowPage([]);
        return params.cursor === undefined
          ? workflowPage([run("ex-a-first", "job-a")], "a-page-2")
          : secondA.promise;
      },
    });
    const pollingA = runtime.pollTasks();
    await settle();
    expect(callsOf(bridge, "workflow.executions.list")).toHaveLength(2);

    bridge.emit("init_state", initResult({ id: "session-b" }));
    await settle();
    secondA.resolve(workflowPage([run("ex-a-late", "job-a")]));
    expect(await pollingA).toBe(0);
    expect(callsOf(bridge, "jobs.durable.list")).toHaveLength(0);

    inB = true;
    expect(await runtime.pollTasks()).toBe(0);
    const workflowCalls = callsOf(bridge, "workflow.executions.list");
    expect(workflowCalls.at(-1)?.params).toEqual({ limit: 50 });
    expect(callsOf(bridge, "jobs.durable.list")).toHaveLength(1);
    for (const id of [taskIds.workflow("ex-a-first"), taskIds.workflow("ex-a-late")]) {
      expect(runtime.viewState().sessions["session-a"]?.tasks.byId[id]).toBeUndefined();
      expect(runtime.viewState().sessions["session-b"]?.tasks.byId[id]).toBeUndefined();
    }
  });

  it("the 25-page exact bound never turns an unfinished inventory into authority", async () => {
    let page = 0;
    const { bridge, runtime } = await makeRuntime({
      "workflow.executions.list": () => workflowPage([], `cursor-${++page}`),
    });
    expect(await runtime.pollTasks()).toBe(0);
    expect(callsOf(bridge, "workflow.executions.list")).toHaveLength(25);
    expect(runtime.view().tasks.order).toEqual([]);
  });
});

describe("which lists were read whole (2026-12-25)", () => {
  it("each answered list; not a refused one, nor a page whose rest did not come", async () => {
    let cut = true;
    const { runtime } = await makeRuntime({
      "workflow.executions.list": () => workflowPage([run("ex-1", "job-1")], cut ? "again" : null),
      "jobs.durable.list": () => jobPage([]),
      "loops.list": () => {
        if (cut) throw new Error("503");
        return { loops: [] };
      },
    });
    expect([...runtime.listed()]).toEqual([]);
    await runtime.pollTasks();
    expect([...runtime.listed()].sort()).toEqual(["jobs.durable.list", "team.runs", "teamup.list"]);
    cut = false;
    await runtime.pollTasks();
    expect([...runtime.listed()].sort()).toEqual(["jobs.durable.list", "loops.list", "team.runs", "teamup.list", "workflow.executions.list"]);
  });
});
