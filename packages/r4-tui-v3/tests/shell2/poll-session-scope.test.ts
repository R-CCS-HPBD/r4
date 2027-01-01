import { describe, expect, it } from "bun:test";

import { taskIds } from "../../../r4-console-core/src/tasks/index";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { FakeBridge, initResult, settle } from "./helpers";

async function answer(request: { resolve(value: unknown): void }, value: unknown): Promise<void> {
  request.resolve(value);
  await settle();
}

async function refuse(request: { reject(err: Error): void }, message: string): Promise<void> {
  request.reject(new Error(message));
  await settle();
}

async function emptyInventory(bridge: FakeBridge, first: number): Promise<void> {
  await answer(bridge.requests[first]!, { status: "ok", count: 0, executions: [], next_cursor: null });
  await answer(bridge.requests[first + 1]!, { jobs: [], total: 0, next_cursor: null });
}

/** The poll reads TeamService plan runs last (G8, 2026-12-04): answered at
 * once and not counted, so the request indices below stay the list order.
 * So is the plan of record a completed poll reads (2026-12-24, TODO-2). */
class PollBridge extends FakeBridge {
  override request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (method === "get_session_plan") return Promise.resolve({ steps: [] });
    return method === "team.runs" ? Promise.resolve({ runs: [], count: 0 }) : super.request(method, params);
  }
}

describe("shell2 Task polling across sessions", () => {
  it("does not inherit the previous session's Tasks after a fresh session has none", async () => {
    const bridge = new PollBridge();
    bridge.initResult = initResult({ id: "session-a" });
    const runtime = new SessionRuntime({ bridge, now: () => 1_700_000_000_000 });
    await runtime.start();

    const first = runtime.pollTasks();
    expect(bridge.requests[0]?.method).toBe("teamup.list");
    await answer(bridge.requests[0]!, { sessions: [{ session_id: "team-a", name: "A's team", status: "done", agents: {} }] });
    expect(bridge.requests[1]?.method).toBe("loops.list");
    await answer(bridge.requests[1]!, { loops: [] });
    await emptyInventory(bridge, 2);
    await first;
    expect(runtime.view().tasks.byId[taskIds.teamup("team-a")]).toBeDefined();

    bridge.emit("init_state", initResult({ id: "session-b" }));
    await settle();
    expect(runtime.sessionId).toBe("session-b");

    const second = runtime.pollTasks();
    await answer(bridge.requests[4]!, { sessions: [] });
    await answer(bridge.requests[5]!, { loops: [] });
    await emptyInventory(bridge, 6);
    await second;
    expect(runtime.view().tasks.order).toEqual([]);
  });

  it("drops a team that disappears from a later list without replacing the others", async () => {
    const bridge = new PollBridge();
    bridge.initResult = initResult({ id: "session-a" });
    const runtime = new SessionRuntime({ bridge, now: () => 1_700_000_000_000 });
    await runtime.start();

    const first = runtime.pollTasks();
    await answer(bridge.requests[0]!, { sessions: [
      { session_id: "team-a", name: "obsolete", status: "running", agents: {} },
      { session_id: "team-b", name: "current", status: "done", agents: {} },
    ] });
    await answer(bridge.requests[1]!, { loops: [] });
    await emptyInventory(bridge, 2);
    await answer(bridge.requests[4]!, { session_id: "team-a", status: "running" });
    await first;
    expect(runtime.view().tasks.byId[taskIds.teamup("team-a")]).toBeDefined();
    expect(runtime.view().tasks.byId[taskIds.teamup("team-b")]).toBeDefined();

    const second = runtime.pollTasks();
    await answer(bridge.requests[5]!, { sessions: [{ session_id: "team-b", name: "current", status: "done", agents: {} }] });
    await answer(bridge.requests[6]!, { loops: [] });
    await emptyInventory(bridge, 7);
    await second;
    expect(runtime.view().tasks.byId[taskIds.teamup("team-a")]).toMatchObject({ state: "stopped" });
    expect(runtime.view().tasks.byId[taskIds.teamup("team-a")]?.activity).toContain("no longer listed");
    expect(runtime.view().tasks.byId[taskIds.teamup("team-b")]).toBeDefined();
  });

  it("a refused read neither creates work nor erases the last good Tasks", async () => {
    const bridge = new PollBridge();
    bridge.initResult = initResult({ id: "session-a" });
    const runtime = new SessionRuntime({ bridge, now: () => 1_700_000_000_000 });
    await runtime.start();

    const first = runtime.pollTasks();
    await answer(bridge.requests[0]!, { sessions: [{ session_id: "team-a", name: "live", status: "running", agents: {} }] });
    await answer(bridge.requests[1]!, { loops: [] });
    await emptyInventory(bridge, 2);
    await answer(bridge.requests[4]!, { session_id: "team-a", name: "live", status: "running", agents: {} });
    await first;
    const before = runtime.view().tasks.byId[taskIds.teamup("team-a")];
    expect(before?.state).toBe("running");

    const second = runtime.pollTasks();
    await refuse(bridge.requests[5]!, "403 forbidden");
    await answer(bridge.requests[6]!, { loops: [] });
    await emptyInventory(bridge, 7);
    await answer(bridge.requests[9]!, { session_id: "team-a", name: "live", status: "running", agents: {} });
    expect(await second).toBe(0);
    expect(runtime.view().tasks.byId[taskIds.teamup("team-a")]).toEqual(before);
  });

  it("a late A poll cannot populate B, and B's empty poll keeps retained A separate", async () => {
    const bridge = new PollBridge();
    bridge.initResult = initResult({ id: "session-a" });
    const runtime = new SessionRuntime({ bridge, now: () => 1_700_000_000_000 });
    await runtime.start();

    const first = runtime.pollTasks();
    await answer(bridge.requests[0]!, { sessions: [] });
    await answer(bridge.requests[1]!, { loops: [] });
    await emptyInventory(bridge, 2);
    await first;

    const lateA = runtime.pollTasks();
    bridge.emit("init_state", initResult({ id: "session-b" }));
    await settle();
    expect(await runtime.pollTasks()).toBe(0);
    await answer(bridge.requests[4]!, { sessions: [{ session_id: "team-a-late", name: "late", status: "completed", agents: {} }] });
    await lateA;
    expect(runtime.sessionId).toBe("session-b");
    expect(runtime.view().tasks.order).toEqual([]);

    const secondB = runtime.pollTasks();
    await answer(bridge.requests[5]!, { sessions: [] });
    await answer(bridge.requests[6]!, { loops: [] });
    await emptyInventory(bridge, 7);
    await secondB;
    expect(bridge.requests).toHaveLength(9);
    expect(runtime.view().session.id).toBe("session-b");
    expect(runtime.view().tasks.order).toEqual([]);
    expect(runtime.viewState().sessions["session-a"]?.tasks.byId[taskIds.teamup("team-a-late")]).toBeUndefined();
    expect(runtime.viewState().sessions["session-b"]?.tasks.order).toEqual([]);
  });
});
