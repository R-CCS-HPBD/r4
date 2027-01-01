/**
 * Plan 2026-12-04 gap S1 (interface I1): the rail is shell2's bridge as the
 * frozen classic code sees it. `request` goes through the session runtime
 * (the WireTap), every other member is the raw client's own.
 */
import { describe, expect, it } from "bun:test";
import { turnsOf } from "../../../r4-console-core/src/view/index";
import { type ClassicRail } from "../../src/shell2/commands/classic";
import { type RailRuntime, RELOAD_TIMEOUT_MS, SLASH_METHOD, isRail, railThrough, reloadFailedText, withProjectReload } from "../../src/shell2/commands/rail";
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

// 2026-12-24, audit compute C-1: a typed `/project switch <id>` sends
// `project_switch` and `get_state`; neither answers a snapshot, so the
// runtime kept the task poll closed and the header kept the old project.
describe("a project switch by the frozen code reloads the session (compute C-1)", () => {
  function recorded(fail = "") {
    const asked: Array<[string, Rec | undefined, number | undefined]> = [];
    const rt: RailRuntime = {
      request: (method, params, timeoutMs) => {
        asked.push([method, params, timeoutMs]);
        return method === "load_session" && fail !== "" ? Promise.reject(new Error(fail)) : Promise.resolve({ ok: true });
      },
      sessionId: () => "fx-1",
      busy: () => false,
      project: () => "example",
    };
    return { rail: railThrough(rawClient().raw as unknown as ClassicRail, rt), asked };
  }

  it("project_switch is followed by load_session of the session on screen; its answer is the switch's own", async () => {
    const { rail, asked } = recorded();
    const notices: string[] = [];
    const frozen = withProjectReload(rail, (text) => notices.push(text));
    expect(await frozen.request("project_switch", { project_id: "mouse" })).toEqual({ ok: true });
    await settle();
    expect(asked).toEqual([
      ["project_switch", { project_id: "mouse" }, undefined],
      ["load_session", { session_id: "fx-1" }, RELOAD_TIMEOUT_MS],
    ]);
    expect(notices).toEqual([]);
  });

  it("no other request reloads; the rail's other members are its own", async () => {
    const { rail, asked } = recorded();
    const frozen = withProjectReload(rail, () => undefined);
    await frozen.request("get_state", {});
    await frozen.request("project_list", {});
    await settle();
    expect(asked.map(([method]) => method)).toEqual(["get_state", "project_list"]);
    expect([frozen.sessionId(), frozen.busy(), frozen.project()]).toEqual(["fx-1", false, "example"]);
    expect(isRail(frozen)).toBe(true);
  });

  it("a reload that fails is said, and says what to do", async () => {
    const { rail } = recorded("bridge exited");
    const notices: string[] = [];
    await withProjectReload(rail, (text) => notices.push(text)).request("project_switch", { project_id: "mouse" });
    await settle();
    expect(notices).toEqual([reloadFailedText("bridge exited")]);
    expect(notices[0]).toContain("Sessions (^K)");
  });

  it("over the real runtime: the header follows and the task poll runs again", async () => {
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
    const frozen = withProjectReload(rail, () => undefined);

    // The old path: the switch alone closes the poll and nothing opens it.
    const bare = rail.request("project_switch", { project_id: "mouse" });
    bridge.last().resolve({ ok: true, project_id: "mouse" });
    await bare;
    await settle();
    const before = bridge.requests.length;
    expect(await runtime.pollTasks()).toBe(0);
    expect(bridge.requests.length).toBe(before);

    // Through the wrapper: the reload's snapshot names the project.
    const switched = frozen.request("project_switch", { project_id: "mouse" });
    bridge.last().resolve({ ok: true, project_id: "mouse" });
    await switched;
    await settle();
    expect(bridge.last().method).toBe("load_session");
    expect(bridge.last().params).toEqual({ session_id: "fx-1" });
    bridge.last().resolve(initResult({}, { project_id: "mouse" }));
    await settle();
    expect(runtime.view().session.project).toBe("mouse");
    const asked = bridge.requests.length;
    void runtime.pollTasks();
    await settle();
    expect(bridge.requests.length).toBeGreaterThan(asked);
  });
});
