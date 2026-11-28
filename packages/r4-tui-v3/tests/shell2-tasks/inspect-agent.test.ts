/** Lane UX-S4 review (2026-11-27): the child agent's log page while its
 * Thread is on screen (`SessionRuntime.inspectAgent`, every 2 s). */

import { describe, expect, test } from "bun:test";

import { SessionRuntime } from "../../src/shell2/state/runtime";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

async function withAgent() {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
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
