/** Lane UX-S4 review (2026-11-27): the child agent's log page while its
 * Thread is on screen (`SessionRuntime.inspectAgent`, every 2 s). */

import { describe, expect, test } from "bun:test";

import { SessionRuntime } from "../../src/shell2/state/runtime";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

async function withAgent(session: Record<string, unknown> = {}) {
  const bridge = new FakeBridge();
  bridge.initResult = initResult(session);
  const runtime = new SessionRuntime({ bridge, now: () => 1_000 });
  await runtime.start();
  bridge.deliver({ event: { type: "agent_spawn", message: "", data: { agent_id: "agent-1", child_session_id: "child-1", task: "check" } } });
  return { bridge, runtime };
}

const pages = (bridge: FakeBridge) => bridge.requests.filter((req) => req.method === "inspect_subagent");

describe("inspectAgent", () => {
  test("reads one page of the child's own session", async () => {
    const { bridge, runtime } = await withAgent();
    expect(runtime.inspectAgent("agent-1")).toBe(true);
    expect(pages(bridge).map((req) => req.params)).toEqual([{ session_id: "child-1", after_id: 0, limit: 200 }]);
    expect(runtime.inspectAgent("agent-unknown")).toBe(false);
  });

  // 2026-12-24 (audit AGENT-3): the page of a child of a remote session
  // was asked of the local store only, where it is not.
  test("a child of a session on a venue is read from that venue", async () => {
    const { bridge, runtime } = await withAgent({ venue: "fx-hpc" });
    expect(runtime.view().session.venue).toBe("fx-hpc");
    runtime.inspectAgent("agent-1");
    expect(pages(bridge).map((req) => req.params)).toEqual([{ session_id: "child-1", after_id: 0, limit: 200, remote: true }]);
  });

  // 2026-12-24 (audit AGENT-4): a child no `agent_spawn` announced could
  // not be read at all: `inspectAgent` knew only children seen on this wire.
  test("a stored child is read by its own session id; its Task then pages like any agent", async () => {
    const bridge = new FakeBridge();
    bridge.initResult = initResult();
    const runtime = new SessionRuntime({ bridge, now: () => 1_000 });
    await runtime.start();
    expect(runtime.inspectAgent("agent-9")).toBe(false);
    const read = runtime.inspectChild("child-9");
    expect(pages(bridge).map((req) => req.params)).toEqual([{ session_id: "child-9", after_id: 0, limit: 200 }]);
    pages(bridge)[0]!.resolve({
      session_id: "child-9",
      session: { id: "child-9", agent_id: "agent-9", task: "review the residuals", status: "completed" },
      events: [{ id: 1, event_type: "session_start", message: "Subagent started", data: {} }],
    });
    expect(await read).toBe("agent-9");
    expect(runtime.view().tasks.byId["agent-9"]).toMatchObject({ kind: "agent", title: "review the residuals", state: "done" });
    expect(runtime.inspectAgent("agent-9")).toBe(true);
    expect(pages(bridge)[1]?.params).toEqual({ session_id: "child-9", after_id: 1, limit: 200 });
    // Known now: asking again by child id makes no request.
    expect(await runtime.inspectChild("child-9")).toBe("agent-9");
    expect(pages(bridge)).toHaveLength(2);
  });

  test("a child the bridge does not know, or no id: no Task", async () => {
    const bridge = new FakeBridge();
    bridge.initResult = initResult();
    const runtime = new SessionRuntime({ bridge, now: () => 1_000 });
    await runtime.start();
    expect(await runtime.inspectChild("")).toBe("");
    const read = runtime.inspectChild("child-x");
    pages(bridge)[0]!.reject(new Error("subagent session not found: child-x"));
    expect(await read).toBe("");
  });

  test("a slow bridge is not asked again while a page is still out", async () => {
    const { bridge, runtime } = await withAgent();
    runtime.inspectAgent("agent-1");
    runtime.inspectAgent("agent-1");
    runtime.inspectAgent("agent-1");
    expect(pages(bridge)).toHaveLength(1);
    pages(bridge)[0]!.resolve({ session_id: "child-1", events: [] });
    await settle();
    runtime.inspectAgent("agent-1");
    expect(pages(bridge)).toHaveLength(2);
  });

  test("a failed page frees the next read", async () => {
    const { bridge, runtime } = await withAgent();
    runtime.inspectAgent("agent-1");
    pages(bridge)[0]!.reject(new Error("timeout"));
    await settle();
    runtime.inspectAgent("agent-1");
    expect(pages(bridge)).toHaveLength(2);
  });
});
