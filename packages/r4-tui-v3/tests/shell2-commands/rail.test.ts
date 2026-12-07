/**
 * Plan 2026-12-04 gap S1 (interface I1): the rail is shell2's bridge as the
 * frozen classic code sees it. `request` goes through the session runtime
 * (the WireTap), every other member is the raw client's own.
 */
import { describe, expect, it } from "bun:test";
import { turnsOf } from "../../../r4-console-core/src/view/index";
import { type ClassicRail } from "../../src/shell2/commands/classic";
import { type RailRuntime, SLASH_METHOD, isRail, railThrough } from "../../src/shell2/commands/rail";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

type Rec = Record<string, unknown>;

/** A raw client that records each member it was asked for. */
function rawClient() {
  const calls: string[] = [];
  const raw = {
    request: (method: string) => {
      calls.push(`raw:${method}`);
      return Promise.resolve({ raw: true });
    },
    respondAskUser: (id: string | number, answer: string | null) => calls.push(`respondAskUser:${id}:${answer}`),
    respondApproval: (id: string | number, decision: string) => calls.push(`respondApproval:${id}:${decision}`),
    cancelTurn: () => calls.push("cancelTurn"),
    on: (channel: string, _handler?: unknown) => calls.push(`on:${channel}`),
    off: (channel: string, _handler?: unknown) => calls.push(`off:${channel}`),
    ensureStarted: () => Promise.resolve(calls.push("ensureStarted")).then(() => undefined),
    reconnect() {
      // A method that reads `this`: the rail binds the raw client.
      calls.push(`reconnect:${this === raw}`);
      return Promise.resolve();
    },
  };
  return { raw, calls };
}

function runtimeStub(busy = false) {
  const asked: Array<[string, Rec | undefined]> = [];
  const rt: RailRuntime = {
    request: (method, params) => {
      asked.push([method, params]);
      return Promise.resolve({ tapped: true });
    },
    sessionId: () => "fx-1",
    busy: () => busy,
    project: () => "example",
  };
  return { rt, asked };
}

describe("railThrough", () => {
  it("request goes through the runtime, not the raw client", async () => {
    const { raw, calls } = rawClient();
    const { rt, asked } = runtimeStub();
    const rail = railThrough(raw as unknown as ClassicRail, rt);
    expect(await rail.request("get_job", { job_id: "j1" }, 5)).toEqual({ tapped: true });
    expect(asked).toEqual([["get_job", { job_id: "j1" }]]);
    expect(calls).toEqual([]);
  });

  it("every other member reaches the raw client, bound to it", async () => {
    const { raw, calls } = rawClient();
    const rail = railThrough(raw as unknown as ClassicRail, runtimeStub().rt) as unknown as typeof raw;
    const handler = () => undefined;
    rail.on("event", handler);
    rail.off("event", handler);
    await rail.reconnect();
    rail.respondAskUser(7, "yes");
    rail.respondApproval(8, "once");
    rail.cancelTurn();
    await rail.ensureStarted();
    expect(calls).toEqual(["on:event", "off:event", "reconnect:true", "respondAskUser:7:yes", "respondApproval:8:once", "cancelTurn", "ensureStarted"]);
  });

  it("carries the runtime's session, busy flag and project for the mirror", () => {
    const rail = railThrough(rawClient().raw as unknown as ClassicRail, runtimeStub(true).rt);
    expect([rail.sessionId(), rail.busy(), rail.project()]).toEqual(["fx-1", true, "example"]);
    expect(isRail(rail)).toBe(true);
    expect(isRail({ request: () => undefined })).toBe(false);
    expect(isRail(null)).toBe(false);
  });

  it("a slash command sent while a turn runs goes on the raw client (its reply would close the turn)", async () => {
    const { raw, calls } = rawClient();
    const { rt, asked } = runtimeStub(true);
    const rail = railThrough(raw as unknown as ClassicRail, rt);
    await rail.request(SLASH_METHOD, { command: "/theme list" });
    await rail.request("get_job", { job_id: "j1" });
    expect(calls).toEqual([`raw:${SLASH_METHOD}`]);
    expect(asked.map(([method]) => method)).toEqual(["get_job"]);
  });
});

describe("the rail over a real session runtime", () => {
  async function started() {
    const bridge = new FakeBridge();
    bridge.initResult = initResult();
    const runtime = new SessionRuntime({ bridge, now: () => 0 });
    await runtime.start();
    const rail = railThrough(bridge as unknown as ClassicRail, {
      request: (m, p, t) => runtime.request(m, p, t),
      sessionId: () => runtime.sessionId,
      busy: () => runtime.busy(),
      project: () => runtime.view().session.project,
    });
    return { bridge, runtime, rail };
  }

  async function oneTurn(bridge: FakeBridge, runtime: SessionRuntime, text: string): Promise<void> {
    runtime.submit(text);
    bridge.last().resolve({ response: `reply to ${text}` });
    await settle();
  }

  it("/clear through the rail empties the Thread (the projection folds `cleared`)", async () => {
    const { bridge, runtime, rail } = await started();
    await oneTurn(bridge, runtime, "hello there");
    expect(turnsOf(runtime.view()).map((turn) => turn.user)).toEqual(["hello there"]);
    const asked = rail.request(SLASH_METHOD, { command: "/clear" });
    bridge.last().resolve({ handled: true, cleared: true, output: [], state: initResult() });
    await asked;
    await settle();
    expect(turnsOf(runtime.view())).toEqual([]);
  });

  it("a command that runs no turn (/theme) leaves the runtime idle and adds no Thread row", async () => {
    const { bridge, runtime, rail } = await started();
    await oneTurn(bridge, runtime, "hello");
    const asked = rail.request(SLASH_METHOD, { command: "/theme list" });
    bridge.last().resolve({ handled: true, cleared: false, output: [{ kind: "system", text: "themes: dark" }], state: initResult() });
    await asked;
    await settle();
    expect(runtime.busy()).toBe(false);
    expect(turnsOf(runtime.view()).map((turn) => turn.user)).toEqual(["hello"]);
  });

  it("mid-turn, a slash command's reply does not close the running turn", async () => {
    const { bridge, runtime, rail } = await started();
    runtime.submit("long question");
    const turn = bridge.last();
    const asked = rail.request(SLASH_METHOD, { command: "/theme list" });
    bridge.last().resolve({ handled: true, cleared: false, output: [], state: initResult() });
    await asked;
    await settle();
    expect(runtime.busy()).toBe(true);
    turn.resolve({ response: "done" });
    await settle();
    expect(turnsOf(runtime.view()).map((one) => one.user)).toEqual(["long question"]);
  });
});
